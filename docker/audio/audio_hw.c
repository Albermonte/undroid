// SPDX-License-Identifier: MIT
// Android's primary audio HAL (a legacy audio.primary module, which
// android.hardware.audio.service loads): playback goes to the kernel's sound
// card (kwsnd, which the page plays with Web Audio) through OSS emulation
// (/dev/dsp); without a card it is paced and dropped. Recording is silence.
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <time.h>
#include <unistd.h>

#include <android/log.h>
#include <hardware/audio.h>
#include <hardware/hardware.h>
#include <linux/soundcard.h>

#define TAG "audio_hw_undroid"
#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, TAG, __VA_ARGS__)
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)

#define DSP "/dev/dsp"
#define OUT_RATE 44100
#define OUT_CHANNELS AUDIO_CHANNEL_OUT_STEREO
#define OUT_FRAME 4
// 8 fragments of 2^11 bytes: 93 ms queued in the kernel
#define OUT_FRAGMENT_SHIFT 11
#define OUT_FRAGMENT_COUNT 8
#define OUT_FRAGMENT_BYTES (1 << OUT_FRAGMENT_SHIFT)
#define OUT_FRAGMENTS ((OUT_FRAGMENT_COUNT << 16) | OUT_FRAGMENT_SHIFT)
// Writes of whole fragments: OSS holds a partial one back, and
// SNDCTL_DSP_GETODELAY leaves it out. 1024 frames (23 ms) is also over
// AudioFlinger's 20 ms and a multiple of its mixer's 16 frames
#define OUT_PERIOD_FRAMES (2 * OUT_FRAGMENT_BYTES / OUT_FRAME)
#define CARD_RETRY_NS 1000000000
#define IN_RATE 48000
#define IN_PERIOD_FRAMES 960

struct out {
	struct audio_stream_out stream;
	pthread_mutex_t lock;
	int fd;
	bool card_failed;
	int64_t retry_at_ns;
	_Atomic uint32_t latency_ms;
	uint64_t frames;
	uint64_t presented;
	struct timespec presented_at;
	int64_t drained_at_ns;
	struct timespec paced_until;
};

struct dev {
	struct audio_hw_device device;
	_Atomic bool mic_muted;
};

struct in {
	struct audio_stream_in stream;
	uint32_t rate;
	audio_channel_mask_t channels;
	struct timespec paced_until;
};

static int64_t ns_of(struct timespec t) {
	return (int64_t)t.tv_sec * 1000000000 + t.tv_nsec;
}

static struct timespec at_ns(int64_t ns) {
	return (struct timespec){ .tv_sec = ns / 1000000000, .tv_nsec = ns % 1000000000 };
}

static int64_t now_ns(void) {
	struct timespec now;
	clock_gettime(CLOCK_MONOTONIC, &now);
	return ns_of(now);
}

// Sleep until `until` moves on by `ns`, from now if it has passed, so a
// stream without a card takes as long as it would to play
static void pace(struct timespec *until, int64_t ns) {
	struct timespec now;
	clock_gettime(CLOCK_MONOTONIC, &now);
	int64_t next = ns_of(*until) > ns_of(now) ? ns_of(*until) + ns : ns_of(now) + ns;
	*until = at_ns(next);
	clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, until, NULL);
}

static int dsp_open(struct out *o) {
	int fd = open(DSP, O_WRONLY | O_CLOEXEC);
	if (fd < 0) {
		int err = -errno;
		if (!o->card_failed) LOGW("%s: %s, playing nowhere, trying again each second", DSP, strerror(-err));
		return err;
	}
	int frag = OUT_FRAGMENTS, fmt = AFMT_S16_LE, channels = 2, rate = OUT_RATE;
	ioctl(fd, SNDCTL_DSP_SETFRAGMENT, &frag);
	errno = 0;
	if (ioctl(fd, SNDCTL_DSP_SETFMT, &fmt) < 0 || fmt != AFMT_S16_LE ||
		ioctl(fd, SNDCTL_DSP_CHANNELS, &channels) < 0 || channels != 2 ||
		ioctl(fd, SNDCTL_DSP_SPEED, &rate) < 0 || rate != OUT_RATE) {
		int err = errno ? -errno : -EINVAL;
		if (!o->card_failed)
			LOGW("%s: no S16 stereo at %d Hz (format %#x, %d channels, %d Hz), playing nowhere, trying again each second",
				DSP, OUT_RATE, fmt, channels, rate);
		close(fd);
		return err;
	}
	audio_buf_info space;
	if (ioctl(fd, SNDCTL_DSP_GETOSPACE, &space) == 0 && space.fragstotal > 0)
		o->latency_ms = (uint32_t)((uint64_t)space.fragstotal * space.fragsize * 1000 / (OUT_RATE * OUT_FRAME));
	o->fd = fd;
	return 0;
}

static void dsp_close(struct out *o) {
	if (o->fd < 0) return;
	close(o->fd);
	o->fd = -1;
}

static uint32_t out_get_sample_rate(const struct audio_stream *s) {
	(void)s;
	return OUT_RATE;
}

static int out_set_sample_rate(struct audio_stream *s, uint32_t rate) {
	(void)s;
	return rate == OUT_RATE ? 0 : -ENOSYS;
}

static size_t out_get_buffer_size(const struct audio_stream *s) {
	(void)s;
	return OUT_PERIOD_FRAMES * OUT_FRAME;
}

static audio_channel_mask_t out_get_channels(const struct audio_stream *s) {
	(void)s;
	return OUT_CHANNELS;
}

static audio_format_t out_get_format(const struct audio_stream *s) {
	(void)s;
	return AUDIO_FORMAT_PCM_16_BIT;
}

static int out_set_format(struct audio_stream *s, audio_format_t format) {
	(void)s;
	return format == AUDIO_FORMAT_PCM_16_BIT ? 0 : -ENOSYS;
}

static int out_standby(struct audio_stream *s) {
	struct out *o = (struct out *)s;
	pthread_mutex_lock(&o->lock);
	dsp_close(o);
	o->retry_at_ns = 0;
	pthread_mutex_unlock(&o->lock);
	return 0;
}

static int stream_dump(const struct audio_stream *s, int fd) {
	(void)s;
	(void)fd;
	return 0;
}

static int stream_set_parameters(struct audio_stream *s, const char *kv) {
	(void)s;
	(void)kv;
	return 0;
}

static char *stream_get_parameters(const struct audio_stream *s, const char *keys) {
	(void)s;
	(void)keys;
	return strdup("");
}

static int stream_effect(const struct audio_stream *s, effect_handle_t effect) {
	(void)s;
	(void)effect;
	return 0;
}

static uint32_t out_get_latency(const struct audio_stream_out *s) {
	return ((const struct out *)s)->latency_ms;
}

static int out_set_volume(struct audio_stream_out *s, float left, float right) {
	(void)s;
	(void)left;
	(void)right;
	return -ENOSYS;
}

// When what has been written will have played: the card's queue from now,
// or the end of the paced silence without a card
static int64_t drain_time(const struct out *o) {
	if (o->fd < 0) return ns_of(o->paced_until);
	int queued = 0;
	if (ioctl(o->fd, SNDCTL_DSP_GETODELAY, &queued) < 0) queued = 0;
	return now_ns() + (int64_t)(queued / OUT_FRAME) * 1000000000 / OUT_RATE;
}

static ssize_t out_write(struct audio_stream_out *s, const void *buffer, size_t bytes) {
	struct out *o = (struct out *)s;
	pthread_mutex_lock(&o->lock);
	if (o->fd < 0 && now_ns() >= o->retry_at_ns) {
		if (dsp_open(o)) {
			o->card_failed = true;
			o->retry_at_ns = now_ns() + CARD_RETRY_NS;
		}
	}
	const char *p = buffer;
	size_t left = bytes;
	while (o->fd >= 0 && left > 0) {
		ssize_t n = write(o->fd, p, left);
		if (n < 0 && errno == EINTR) continue;
		if (n <= 0) {
			if (!o->card_failed)
				LOGW("%s: write: %s, playing nowhere, trying again each second", DSP, n < 0 ? strerror(errno) : "nothing written");
			dsp_close(o);
			o->card_failed = true;
			o->retry_at_ns = now_ns() + CARD_RETRY_NS;
			break;
		}
		p += n;
		left -= (size_t)n;
	}
	if (o->card_failed && o->fd >= 0 && bytes > 0 && left == 0) {
		LOGI("%s: playing again", DSP);
		o->card_failed = false;
	}
	if (left > 0) pace(&o->paced_until, (int64_t)(left / OUT_FRAME) * 1000000000 / OUT_RATE);
	o->frames += bytes / OUT_FRAME;
	o->drained_at_ns = drain_time(o);
	pthread_mutex_unlock(&o->lock);
	return (ssize_t)bytes;
}

static int out_get_render_position(const struct audio_stream_out *s, uint32_t *dsp_frames) {
	(void)s;
	(void)dsp_frames;
	return -EINVAL;
}

static int out_get_next_write_timestamp(const struct audio_stream_out *s, int64_t *timestamp) {
	(void)s;
	(void)timestamp;
	return -EINVAL;
}

static int out_get_presentation_position(const struct audio_stream_out *s, uint64_t *frames, struct timespec *timestamp) {
	struct out *o = (struct out *)s;
	pthread_mutex_lock(&o->lock);
	int queued = 0;
	if (o->fd >= 0 && ioctl(o->fd, SNDCTL_DSP_GETODELAY, &queued) < 0) {
		pthread_mutex_unlock(&o->lock);
		return -ENODATA;
	}
	uint64_t pending = (uint64_t)queued / OUT_FRAME;
	uint64_t played = o->frames > pending ? o->frames - pending : 0;
	// The card's delay can grow by more than a write, as when the page
	// queues what it held until the visitor's first gesture: the position
	// stays at the last frame known played, with the time it was. With
	// nothing queued, that frame played when the queue ran out, if the
	// queue ran out when it was due to
	if (played > o->presented) {
		int64_t at = now_ns();
		if (pending == 0 && o->drained_at_ns < at && o->drained_at_ns > ns_of(o->presented_at)) at = o->drained_at_ns;
		o->presented = played;
		o->presented_at = at_ns(at);
	}
	*frames = o->presented;
	*timestamp = o->presented_at;
	pthread_mutex_unlock(&o->lock);
	return 0;
}

static uint32_t in_get_sample_rate(const struct audio_stream *s) {
	return ((const struct in *)s)->rate;
}

static int in_set_sample_rate(struct audio_stream *s, uint32_t rate) {
	(void)s;
	(void)rate;
	return -ENOSYS;
}

static size_t in_frame_size(const struct in *i) {
	return audio_channel_count_from_in_mask(i->channels) * sizeof(int16_t);
}

static size_t in_get_buffer_size(const struct audio_stream *s) {
	const struct in *i = (const struct in *)s;
	return (size_t)IN_PERIOD_FRAMES * i->rate / IN_RATE * in_frame_size(i);
}

static audio_channel_mask_t in_get_channels(const struct audio_stream *s) {
	return ((const struct in *)s)->channels;
}

static audio_format_t in_get_format(const struct audio_stream *s) {
	(void)s;
	return AUDIO_FORMAT_PCM_16_BIT;
}

static int in_set_format(struct audio_stream *s, audio_format_t format) {
	(void)s;
	return format == AUDIO_FORMAT_PCM_16_BIT ? 0 : -ENOSYS;
}

static int in_standby(struct audio_stream *s) {
	(void)s;
	return 0;
}

static int in_set_gain(struct audio_stream_in *s, float gain) {
	(void)s;
	(void)gain;
	return 0;
}

static ssize_t in_read(struct audio_stream_in *s, void *buffer, size_t bytes) {
	struct in *i = (struct in *)s;
	memset(buffer, 0, bytes);
	pace(&i->paced_until, (int64_t)(bytes / in_frame_size(i)) * 1000000000 / i->rate);
	return (ssize_t)bytes;
}

static uint32_t in_get_input_frames_lost(struct audio_stream_in *s) {
	(void)s;
	return 0;
}

static bool in_config_ok(const struct audio_config *c) {
	return c->format == AUDIO_FORMAT_PCM_16_BIT && c->sample_rate >= 8000 && c->sample_rate <= 48000 &&
		(c->channel_mask == AUDIO_CHANNEL_IN_MONO || c->channel_mask == AUDIO_CHANNEL_IN_STEREO);
}

static int adev_open_output_stream(struct audio_hw_device *dev, audio_io_handle_t handle, audio_devices_t devices,
	audio_output_flags_t flags, struct audio_config *config, struct audio_stream_out **stream_out, const char *address) {
	(void)dev;
	(void)handle;
	(void)devices;
	(void)flags;
	(void)address;
	*stream_out = NULL;
	if (config->sample_rate != OUT_RATE || config->channel_mask != OUT_CHANNELS || config->format != AUDIO_FORMAT_PCM_16_BIT) {
		config->sample_rate = OUT_RATE;
		config->channel_mask = OUT_CHANNELS;
		config->format = AUDIO_FORMAT_PCM_16_BIT;
		return -EINVAL;
	}
	struct out *o = calloc(1, sizeof(*o));
	if (!o) return -ENOMEM;
	pthread_mutex_init(&o->lock, NULL);
	o->fd = -1;
	clock_gettime(CLOCK_MONOTONIC, &o->presented_at);
	o->latency_ms =(uint32_t)((uint64_t)OUT_FRAGMENT_COUNT * OUT_FRAGMENT_BYTES * 1000 / (OUT_RATE * OUT_FRAME));
	o->stream.common.get_sample_rate = out_get_sample_rate;
	o->stream.common.set_sample_rate = out_set_sample_rate;
	o->stream.common.get_buffer_size = out_get_buffer_size;
	o->stream.common.get_channels = out_get_channels;
	o->stream.common.get_format = out_get_format;
	o->stream.common.set_format = out_set_format;
	o->stream.common.standby = out_standby;
	o->stream.common.dump = stream_dump;
	o->stream.common.set_parameters = stream_set_parameters;
	o->stream.common.get_parameters = stream_get_parameters;
	o->stream.common.add_audio_effect = stream_effect;
	o->stream.common.remove_audio_effect = stream_effect;
	o->stream.get_latency = out_get_latency;
	o->stream.set_volume = out_set_volume;
	o->stream.write = out_write;
	o->stream.get_render_position = out_get_render_position;
	o->stream.get_next_write_timestamp = out_get_next_write_timestamp;
	o->stream.get_presentation_position = out_get_presentation_position;
	*stream_out = &o->stream;
	LOGI("output stream open: %d Hz, S16 stereo, %d frames a write", OUT_RATE, OUT_PERIOD_FRAMES);
	return 0;
}

static void adev_close_output_stream(struct audio_hw_device *dev, struct audio_stream_out *s) {
	(void)dev;
	struct out *o = (struct out *)s;
	dsp_close(o);
	pthread_mutex_destroy(&o->lock);
	free(o);
}

static int adev_open_input_stream(struct audio_hw_device *dev, audio_io_handle_t handle, audio_devices_t devices,
	struct audio_config *config, struct audio_stream_in **stream_in, audio_input_flags_t flags, const char *address,
	audio_source_t source) {
	(void)dev;
	(void)handle;
	(void)devices;
	(void)flags;
	(void)address;
	(void)source;
	*stream_in = NULL;
	if (!in_config_ok(config)) {
		config->sample_rate = IN_RATE;
		config->channel_mask = AUDIO_CHANNEL_IN_MONO;
		config->format = AUDIO_FORMAT_PCM_16_BIT;
		return -EINVAL;
	}
	struct in *i = calloc(1, sizeof(*i));
	if (!i) return -ENOMEM;
	i->rate = config->sample_rate;
	i->channels = config->channel_mask;
	i->stream.common.get_sample_rate = in_get_sample_rate;
	i->stream.common.set_sample_rate = in_set_sample_rate;
	i->stream.common.get_buffer_size = in_get_buffer_size;
	i->stream.common.get_channels = in_get_channels;
	i->stream.common.get_format = in_get_format;
	i->stream.common.set_format = in_set_format;
	i->stream.common.standby = in_standby;
	i->stream.common.dump = stream_dump;
	i->stream.common.set_parameters = stream_set_parameters;
	i->stream.common.get_parameters = stream_get_parameters;
	i->stream.common.add_audio_effect = stream_effect;
	i->stream.common.remove_audio_effect = stream_effect;
	i->stream.set_gain = in_set_gain;
	i->stream.read = in_read;
	i->stream.get_input_frames_lost = in_get_input_frames_lost;
	*stream_in = &i->stream;
	return 0;
}

static void adev_close_input_stream(struct audio_hw_device *dev, struct audio_stream_in *s) {
	(void)dev;
	free(s);
}

static int adev_init_check(const struct audio_hw_device *dev) {
	(void)dev;
	return 0;
}

static int adev_set_voice_volume(struct audio_hw_device *dev, float volume) {
	(void)dev;
	(void)volume;
	return -ENOSYS;
}

static int adev_set_master_volume(struct audio_hw_device *dev, float volume) {
	(void)dev;
	(void)volume;
	return -ENOSYS;
}

static int adev_get_master_volume(struct audio_hw_device *dev, float *volume) {
	(void)dev;
	(void)volume;
	return -ENOSYS;
}

static int adev_set_master_mute(struct audio_hw_device *dev, bool muted) {
	(void)dev;
	(void)muted;
	return -ENOSYS;
}

static int adev_get_master_mute(struct audio_hw_device *dev, bool *muted) {
	(void)dev;
	(void)muted;
	return -ENOSYS;
}

static int adev_set_mode(struct audio_hw_device *dev, audio_mode_t mode) {
	(void)dev;
	(void)mode;
	return 0;
}

static int adev_set_mic_mute(struct audio_hw_device *dev, bool state) {
	((struct dev *)dev)->mic_muted = state;
	return 0;
}

static int adev_get_mic_mute(const struct audio_hw_device *dev, bool *state) {
	*state = ((const struct dev *)dev)->mic_muted;
	return 0;
}

static int adev_set_parameters(struct audio_hw_device *dev, const char *kv) {
	(void)dev;
	(void)kv;
	return 0;
}

static char *adev_get_parameters(const struct audio_hw_device *dev, const char *keys) {
	(void)dev;
	(void)keys;
	return strdup("");
}

static size_t adev_get_input_buffer_size(const struct audio_hw_device *dev, const struct audio_config *config) {
	(void)dev;
	if (!in_config_ok(config)) return 0;
	return (size_t)IN_PERIOD_FRAMES * config->sample_rate / IN_RATE * audio_channel_count_from_in_mask(config->channel_mask) *
		sizeof(int16_t);
}

static int adev_dump(const struct audio_hw_device *dev, int fd) {
	(void)dev;
	(void)fd;
	return 0;
}

static int adev_close(hw_device_t *device) {
	free(device);
	return 0;
}

static int adev_open(const hw_module_t *module, const char *name, hw_device_t **device) {
	if (strcmp(name, AUDIO_HARDWARE_INTERFACE) != 0) return -EINVAL;
	struct dev *wrapper = calloc(1, sizeof(*wrapper));
	if (!wrapper) return -ENOMEM;
	struct audio_hw_device *d = &wrapper->device;
	d->common.tag = HARDWARE_DEVICE_TAG;
	d->common.version = AUDIO_DEVICE_API_VERSION_2_0;
	d->common.module = (struct hw_module_t *)module;
	d->common.close = adev_close;
	d->init_check = adev_init_check;
	d->set_voice_volume = adev_set_voice_volume;
	d->set_master_volume = adev_set_master_volume;
	d->get_master_volume = adev_get_master_volume;
	d->set_master_mute = adev_set_master_mute;
	d->get_master_mute = adev_get_master_mute;
	d->set_mode = adev_set_mode;
	d->set_mic_mute = adev_set_mic_mute;
	d->get_mic_mute = adev_get_mic_mute;
	d->set_parameters = adev_set_parameters;
	d->get_parameters = adev_get_parameters;
	d->get_input_buffer_size = adev_get_input_buffer_size;
	d->open_output_stream = adev_open_output_stream;
	d->close_output_stream = adev_close_output_stream;
	d->open_input_stream = adev_open_input_stream;
	d->close_input_stream = adev_close_input_stream;
	d->dump = adev_dump;
	*device = &d->common;
	return 0;
}

static struct hw_module_methods_t methods = { .open = adev_open };

__attribute__((visibility("default"))) struct audio_module HAL_MODULE_INFO_SYM = {
	.common = {
		.tag = HARDWARE_MODULE_TAG,
		.module_api_version = AUDIO_MODULE_API_VERSION_0_1,
		.hal_api_version = HARDWARE_HAL_API_VERSION,
		.id = AUDIO_HARDWARE_MODULE_ID,
		.name = "Undroid audio HAL (kwsnd)",
		.author = "Undroid",
		.methods = &methods,
	},
};
