// SPDX-License-Identifier: GPL-2.0-or-later
// Guest (Alpine): shows Android 16's screen on virtio-gpu with KMS. redroid's
// composer (hwcomposer.redroid.so, ro.boot.use_redroid_stream=1) composes with
// GLES only while a client is connected to /ipc/hwcomposer.sock, and per frame
// sends it the client target: 64 bytes from its gralloc handle, then one byte
// carrying the buffer's fd (SCM_RIGHTS). Its set() waits for a reply before
// the next frame. Host GPU mode (gralloc.gbm) sends libdrm's gralloc_handle_t
// and a virtio-gpu dma-buf, scanned out as it is: virgl renders it on the
// host, so its guest pages are stale and it is never copied. Guest mode
// (gralloc.redroid, AOSP's default gralloc) sends a private_handle_t and an
// ashmem buffer, copied into a dumb buffer, which virtio-gpu always makes
// XRGB8888. Both need Android's size to be the display mode's.
// Build: zig cc -target aarch64-linux-musl -static -O2 -o redroid-scanout redroid-scanout.c
//   redroid-scanout /dev/dri/card0 /android/ipc/hwcomposer.sock
//     exits 0 once it holds the display and serves the composer in the
//     background
//   redroid-scanout --has-3d /dev/dri/card0   (exit 0: virgl, for host mode)
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>
#include <drm/drm.h>
#include <drm/drm_fourcc.h>
#include <drm/drm_mode.h>
#include <drm/virtgpu_drm.h>

union wire_handle {
	struct {
		int32_t version, num_fds, num_ints, fd;
		uint32_t magic;
	} common;
	struct {
		int32_t version, num_fds, num_ints, prime_fd;
		uint32_t magic, handle_version, width, height, format, usage, stride;
		int32_t data_owner;
		uint64_t modifier, data;
	} gbm;
	struct {
		int32_t version, num_fds, num_ints, fd;
		uint32_t magic, flags;
		int32_t size, offset;
		uint64_t base;
		int32_t pid;
	} ashmem;
	unsigned char bytes[64];
};
_Static_assert(sizeof(union wire_handle) == 64, "the composer sends 64 bytes");

enum { ASHMEM_GRALLOC_MAGIC = 0x3141592, AID_APP_START = 10000 };
enum { HAL_PIXEL_FORMAT_RGBA_8888 = 1, HAL_PIXEL_FORMAT_RGBX_8888 = 2, HAL_PIXEL_FORMAT_BGRA_8888 = 5 };

struct frame {
	int fd;
	uint32_t width, height, stride, fourcc;
	size_t size;
	bool ashmem;
};

struct fb {
	uint32_t handle, id, width, height, stride, fourcc;
};

struct dumb {
	uint32_t handle, id, pitch;
	uint64_t size;
	unsigned char *map;
};

#define FBS 8

struct kms {
	int fd;
	uint32_t crtc, connector;
	struct drm_mode_modeinfo mode;
	uint32_t shown;
	struct fb fbs[FBS];
	unsigned next_evict;
	struct dumb dumbs[2];
};

static void die(const char *what)
{
	fprintf(stderr, "redroid-scanout: %s: %s\n", what, strerror(errno));
	exit(1);
}

static int drm(int fd, unsigned long req, void *arg)
{
	int r;
	do r = ioctl(fd, req, arg);
	while (r < 0 && (errno == EINTR || errno == EAGAIN));
	return r;
}

static void sleep_ms(long ms)
{
	struct timespec ts = { ms / 1000, (ms % 1000) * 1000000 };
	nanosleep(&ts, NULL);
}

static bool has_3d(const char *card)
{
	int fd = open(card, O_RDWR | O_CLOEXEC);
	if (fd < 0) return false;
	int value = 0;
	struct drm_virtgpu_getparam p = { .param = VIRTGPU_PARAM_3D_FEATURES, .value = (uintptr_t)&value };
	bool yes = !drm(fd, DRM_IOCTL_VIRTGPU_GETPARAM, &p) && value;
	close(fd);
	return yes;
}

static bool find_output(struct kms *k)
{
	struct drm_mode_card_res res = { 0 };
	if (drm(k->fd, DRM_IOCTL_MODE_GETRESOURCES, &res)) die("GETRESOURCES");
	uint32_t *crtcs = calloc(res.count_crtcs + 1, 4), *conns = calloc(res.count_connectors + 1, 4);
	res.crtc_id_ptr = (uintptr_t)crtcs;
	res.connector_id_ptr = (uintptr_t)conns;
	res.count_fbs = res.count_encoders = 0;
	if (drm(k->fd, DRM_IOCTL_MODE_GETRESOURCES, &res)) die("GETRESOURCES");
	bool found = false;
	for (uint32_t i = 0; i < res.count_connectors && !found; i++) {
		struct drm_mode_get_connector c = { .connector_id = conns[i] };
		if (drm(k->fd, DRM_IOCTL_MODE_GETCONNECTOR, &c)) continue;
		if (c.connection != 1 || !c.count_modes) continue;
		struct drm_mode_modeinfo *modes = calloc(c.count_modes, sizeof *modes);
		uint32_t *encs = calloc(c.count_encoders + 1, 4);
		c.modes_ptr = (uintptr_t)modes;
		c.encoders_ptr = (uintptr_t)encs;
		c.count_props = 0;
		if (!drm(k->fd, DRM_IOCTL_MODE_GETCONNECTOR, &c) && c.count_encoders) {
			k->mode = modes[0];
			for (uint32_t m = 0; m < c.count_modes; m++)
				if (modes[m].type & DRM_MODE_TYPE_PREFERRED) k->mode = modes[m];
			struct drm_mode_get_encoder e = { .encoder_id = c.encoder_id ? c.encoder_id : encs[0] };
			if (!drm(k->fd, DRM_IOCTL_MODE_GETENCODER, &e)) {
				k->crtc = e.crtc_id;
				for (uint32_t b = 0; !k->crtc && b < res.count_crtcs; b++)
					if (e.possible_crtcs & (1u << b)) k->crtc = crtcs[b];
				k->connector = conns[i];
				found = k->crtc != 0;
			}
		}
		free(modes);
		free(encs);
	}
	free(crtcs);
	free(conns);
	return found;
}

static uint32_t scanout_fourcc(uint32_t hal_format)
{
	switch (hal_format) {
	case HAL_PIXEL_FORMAT_RGBA_8888:
	case HAL_PIXEL_FORMAT_RGBX_8888: return DRM_FORMAT_XBGR8888;
	case HAL_PIXEL_FORMAT_BGRA_8888: return DRM_FORMAT_XRGB8888;
	}
	return 0;
}

static uint32_t ashmem_gralloc_stride(uint32_t width)
{
	return ((width + 1) & ~1u) * 4;
}

static struct frame parse(const struct kms *k, const union wire_handle *h, int fd)
{
	if (h->common.magic == ASHMEM_GRALLOC_MAGIC)
		return (struct frame){
			.fd = fd, .width = k->mode.hdisplay, .height = k->mode.vdisplay,
			.stride = ashmem_gralloc_stride(k->mode.hdisplay), .fourcc = DRM_FORMAT_XBGR8888,
			.size = h->ashmem.size > 0 ? (size_t)h->ashmem.size : 0, .ashmem = true,
		};
	return (struct frame){
		.fd = fd, .width = h->gbm.width, .height = h->gbm.height, .stride = h->gbm.stride,
		.fourcc = scanout_fourcc(h->gbm.format), .size = (size_t)h->gbm.stride * h->gbm.height,
	};
}

static void gem_close(struct kms *k, uint32_t handle)
{
	int e = errno;
	struct drm_gem_close gc = { .handle = handle };
	drm(k->fd, DRM_IOCTL_GEM_CLOSE, &gc);
	errno = e;
}

static bool handle_cached(const struct kms *k, uint32_t handle)
{
	for (int i = 0; i < FBS; i++)
		if (k->fbs[i].id && k->fbs[i].handle == handle) return true;
	return false;
}

static void drop_fb(struct kms *k, struct fb *f, uint32_t keep_handle)
{
	drm(k->fd, DRM_IOCTL_MODE_RMFB, &f->id);
	uint32_t handle = f->handle;
	*f = (struct fb){ 0 };
	if (handle != keep_handle && !handle_cached(k, handle)) gem_close(k, handle);
}

static uint32_t add_fb(struct kms *k, uint32_t handle, uint32_t width, uint32_t height, uint32_t pitch, uint32_t fourcc)
{
	struct drm_mode_fb_cmd2 cmd = {
		.width = width, .height = height, .pixel_format = fourcc,
		.handles = { handle }, .pitches = { pitch },
	};
	return drm(k->fd, DRM_IOCTL_MODE_ADDFB2, &cmd) ? 0 : cmd.fb_id;
}

static uint32_t imported_fb(struct kms *k, uint32_t handle, const struct frame *f)
{
	struct fb *slot = NULL;
	for (int i = 0; i < FBS; i++) {
		struct fb *b = &k->fbs[i];
		if (b->id && b->handle == handle) {
			if (b->width == f->width && b->height == f->height && b->stride == f->stride && b->fourcc == f->fourcc) return b->id;
			if (b->id != k->shown) drop_fb(k, b, handle);
		}
		if (!b->id && !slot) slot = b;
	}
	for (int i = 0; !slot && i < FBS; i++) {
		struct fb *b = &k->fbs[k->next_evict++ % FBS];
		if (b->id != k->shown) {
			drop_fb(k, b, handle);
			slot = b;
		}
	}
	uint32_t id = add_fb(k, handle, f->width, f->height, f->stride, f->fourcc);
	if (id) *slot = (struct fb){ handle, id, f->width, f->height, f->stride, f->fourcc };
	else if (!handle_cached(k, handle)) gem_close(k, handle);
	return id;
}

static uint32_t xbgr_to_xrgb(uint32_t p)
{
	return (p & 0xff00ff00u) | (p & 0xffu) << 16 | (p >> 16 & 0xffu);
}

static bool make_dumb(struct kms *k, struct dumb *d)
{
	struct drm_mode_create_dumb c = { .height = k->mode.vdisplay, .width = k->mode.hdisplay, .bpp = 32 };
	if (drm(k->fd, DRM_IOCTL_MODE_CREATE_DUMB, &c)) return false;
	struct drm_mode_map_dumb m = { .handle = c.handle };
	void *map = MAP_FAILED;
	uint32_t id = 0;
	if (!drm(k->fd, DRM_IOCTL_MODE_MAP_DUMB, &m))
		map = mmap(NULL, c.size, PROT_READ | PROT_WRITE, MAP_SHARED, k->fd, m.offset);
	if (map != MAP_FAILED) id = add_fb(k, c.handle, c.width, c.height, c.pitch, DRM_FORMAT_XRGB8888);
	if (id) {
		*d = (struct dumb){ c.handle, id, c.pitch, c.size, map };
		return true;
	}
	int e = errno;
	if (map != MAP_FAILED) munmap(map, c.size);
	gem_close(k, c.handle);
	errno = e;
	return false;
}

static uint32_t copied_fb(struct kms *k, const struct frame *f)
{
	if (f->size < (size_t)f->stride * f->height) {
		errno = EINVAL;
		return 0;
	}
	struct dumb *d = &k->dumbs[k->shown && k->dumbs[0].id == k->shown];
	if (!d->map && !make_dumb(k, d)) return 0;
	unsigned char *src = mmap(NULL, f->size, PROT_READ, MAP_SHARED, f->fd, 0);
	if (src == MAP_FAILED) return 0;
	for (uint32_t y = 0; y < f->height; y++) {
		const uint32_t *in = (const uint32_t *)(src + (size_t)y * f->stride);
		uint32_t *out = (uint32_t *)(d->map + (size_t)y * d->pitch);
		for (uint32_t x = 0; x < f->width; x++) out[x] = xbgr_to_xrgb(in[x]);
	}
	munmap(src, f->size);
	return d->id;
}

static bool set_crtc(struct kms *k, uint32_t fb)
{
	struct drm_mode_crtc c = {
		.crtc_id = k->crtc, .fb_id = fb, .set_connectors_ptr = (uintptr_t)&k->connector,
		.count_connectors = 1, .mode = k->mode, .mode_valid = 1,
	};
	return drm(k->fd, DRM_IOCTL_MODE_SETCRTC, &c) == 0;
}

static bool flip(struct kms *k, uint32_t fb)
{
	struct drm_mode_crtc_page_flip pf = { .crtc_id = k->crtc, .fb_id = fb, .flags = DRM_MODE_PAGE_FLIP_EVENT };
	if (drm(k->fd, DRM_IOCTL_MODE_PAGE_FLIP, &pf)) return false;
	char ev[256];
	while (read(k->fd, ev, sizeof ev) < 0)
		if (errno != EINTR) return false;
	return true;
}

static const char *show(struct kms *k, const struct frame *f)
{
	uint32_t fb;
	if (f->ashmem) {
		if (!(fb = copied_fb(k, f))) return "copy";
	} else {
		if (!f->fourcc) {
			errno = EINVAL;
			return "pixel format";
		}
		struct drm_prime_handle ph = { .fd = f->fd };
		if (drm(k->fd, DRM_IOCTL_PRIME_FD_TO_HANDLE, &ph)) return "PRIME_FD_TO_HANDLE";
		if (!(fb = imported_fb(k, ph.handle, f))) return "ADDFB2";
	}
	if (k->shown && flip(k, fb)) k->shown = fb;
	else if (set_crtc(k, fb)) k->shown = fb;
	else return "SETCRTC";
	return NULL;
}

static bool recv_all(int s, void *buf, size_t len)
{
	for (size_t got = 0; got < len;) {
		ssize_t n = recv(s, (char *)buf + got, len - got, 0);
		if (n > 0) got += n;
		else if (n == 0 || errno != EINTR) return false;
	}
	return true;
}

static int recv_fd(int s)
{
	char byte;
	union { struct cmsghdr h; char buf[CMSG_SPACE(sizeof(int))]; } ctl;
	struct iovec iov = { &byte, 1 };
	struct msghdr msg = { .msg_iov = &iov, .msg_iovlen = 1, .msg_control = ctl.buf, .msg_controllen = sizeof ctl.buf };
	ssize_t n;
	do n = recvmsg(s, &msg, MSG_CMSG_CLOEXEC);
	while (n < 0 && errno == EINTR);
	if (n <= 0) return -1;
	struct cmsghdr *c = CMSG_FIRSTHDR(&msg);
	if (!c || c->cmsg_level != SOL_SOCKET || c->cmsg_type != SCM_RIGHTS) return -1;
	int fd;
	memcpy(&fd, CMSG_DATA(c), sizeof fd);
	return fd;
}

static int connect_composer(const char *path)
{
	struct sockaddr_un a = { .sun_family = AF_UNIX };
	snprintf(a.sun_path, sizeof a.sun_path, "%s", path);
	for (unsigned long refused = 0;; sleep_ms(250)) {
		int s = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
		if (s < 0) die("socket");
		struct ucred peer;
		socklen_t len = sizeof peer;
		if (!connect(s, (struct sockaddr *)&a, sizeof a) && !getsockopt(s, SOL_SOCKET, SO_PEERCRED, &peer, &len)) {
			if (peer.uid < AID_APP_START) return s;
			if (refused++ < 4) fprintf(stderr, "redroid-scanout: %s is an app's (uid %u), not the composer's\n", path, peer.uid);
		}
		close(s);
	}
}

static void serve(struct kms *k, const char *sock)
{
	unsigned long frames = 0, shown = 0, dropped = 0;
	for (;;) {
		int s = connect_composer(sock);
		fprintf(stderr, "redroid-scanout: connected to %s\n", sock);
		union wire_handle h;
		while (recv_all(s, &h, sizeof h)) {
			int fd = recv_fd(s);
			if (fd < 0) break;
			struct frame f = parse(k, &h, fd);
			const char *failed = show(k, &f);
			if (failed && dropped++ < 4)
				fprintf(stderr, "redroid-scanout: frame %lu %ux%u stride %u fourcc %#x dropped: %s: %s\n", frames,
					f.width, f.height, f.stride, f.fourcc, failed, strerror(errno));
			if (!failed && !shown++)
				fprintf(stderr, "redroid-scanout: frame %lu %ux%u stride %u fourcc %#x shown (%s)\n", frames,
					f.width, f.height, f.stride, f.fourcc, f.ashmem ? "copied" : "imported");
			frames++;
			close(fd);
			if (send(s, "ok", 2, MSG_NOSIGNAL) != 2) break;
		}
		close(s);
		fprintf(stderr, "redroid-scanout: composer gone after %lu frames, %lu dropped\n", frames, dropped);
	}
}

int main(int argc, char **argv)
{
	if (argc == 3 && !strcmp(argv[1], "--has-3d")) return has_3d(argv[2]) ? 0 : 1;
	if (argc != 3) {
		fprintf(stderr, "usage: redroid-scanout /dev/dri/cardN /path/to/hwcomposer.sock\n"
			"       redroid-scanout --has-3d /dev/dri/cardN\n");
		return 2;
	}
	setvbuf(stderr, NULL, _IOLBF, 0);
	struct kms k = { .fd = open(argv[1], O_RDWR | O_CLOEXEC) };
	if (k.fd < 0) die(argv[1]);
	if (drm(k.fd, DRM_IOCTL_SET_MASTER, NULL)) die("SET_MASTER");
	if (!find_output(&k)) {
		fprintf(stderr, "redroid-scanout: no connected output\n");
		return 1;
	}
	fprintf(stderr, "redroid-scanout: crtc %u connector %u mode %ux%u@%u\n", k.crtc, k.connector,
		k.mode.hdisplay, k.mode.vdisplay, k.mode.vrefresh);
	pid_t pid = fork();
	if (pid < 0) die("fork");
	if (pid) return 0;
	setsid();
	serve(&k, argv[2]);
}
