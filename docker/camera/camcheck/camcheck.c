// SPDX-License-Identifier: MIT
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES3/gl3.h>
#include <GLES2/gl2ext.h>
#include <android/hardware_buffer.h>
#include <camera/NdkCameraManager.h>
#include <camera/NdkCameraMetadata.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/videodev2.h>
#include <media/NdkImageReader.h>
#include <media/NdkMediaCodec.h>
#include <media/NdkMediaExtractor.h>
#include <media/NdkMediaFormat.h>
#include <poll.h>
#include <pthread.h>
#include <setjmp.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include <jpeglib.h>

#define FORMAT_NV21 0x11
#define FORMAT_IMPLEMENTATION_DEFINED 0x22
#define FORMAT_YV12 0x32315659
#define FORMAT_Y8 0x20203859
#define USAGE_CAMERA_WRITE (1ULL << 17)
#define USAGE_CAMERA_READ (1ULL << 18)

#define CPU_R AHARDWAREBUFFER_USAGE_CPU_READ_OFTEN
#define CPU_W AHARDWAREBUFFER_USAGE_CPU_WRITE_OFTEN
#define GPU_TEX AHARDWAREBUFFER_USAGE_GPU_SAMPLED_IMAGE
#define COMPOSER AHARDWAREBUFFER_USAGE_COMPOSER_OVERLAY
#define VIDEO_ENC AHARDWAREBUFFER_USAGE_VIDEO_ENCODE

struct combo {
	const char *name;
	uint32_t format;
	uint64_t usage;
};

static const struct combo combos[] = {
	{"impl preview gpu", FORMAT_IMPLEMENTATION_DEFINED, USAGE_CAMERA_WRITE | CPU_W | GPU_TEX | COMPOSER},
	{"impl video enc", FORMAT_IMPLEMENTATION_DEFINED, USAGE_CAMERA_WRITE | CPU_W | VIDEO_ENC},
	{"impl cam zsl", FORMAT_IMPLEMENTATION_DEFINED, USAGE_CAMERA_WRITE | USAGE_CAMERA_READ | CPU_W},
	{"rgba preview gpu", AHARDWAREBUFFER_FORMAT_R8G8B8A8_UNORM, USAGE_CAMERA_WRITE | CPU_W | GPU_TEX | COMPOSER},
	{"rgba video enc", AHARDWAREBUFFER_FORMAT_R8G8B8A8_UNORM, USAGE_CAMERA_WRITE | CPU_W | VIDEO_ENC},
	{"yuv888 imagereader", AHARDWAREBUFFER_FORMAT_Y8Cb8Cr8_420, USAGE_CAMERA_WRITE | CPU_W | CPU_R},
	{"yuv888 preview gpu", AHARDWAREBUFFER_FORMAT_Y8Cb8Cr8_420, USAGE_CAMERA_WRITE | CPU_W | GPU_TEX | COMPOSER},
	{"yuv888 video enc", AHARDWAREBUFFER_FORMAT_Y8Cb8Cr8_420, USAGE_CAMERA_WRITE | CPU_W | VIDEO_ENC},
	{"yv12 cpu", FORMAT_YV12, USAGE_CAMERA_WRITE | CPU_W | CPU_R},
	{"yv12 gpu", FORMAT_YV12, CPU_W | GPU_TEX},
	{"nv21 cpu", FORMAT_NV21, USAGE_CAMERA_WRITE | CPU_W | CPU_R},
	{"y8 cpu", FORMAT_Y8, USAGE_CAMERA_WRITE | CPU_W | CPU_R},
	{"blob jpeg", AHARDWAREBUFFER_FORMAT_BLOB, USAGE_CAMERA_WRITE | CPU_W | CPU_R},
};

static const uint32_t sizes[][2] = {{640, 480}, {1280, 720}, {320, 240}};

static void print_planes(const AHardwareBuffer_Planes *p) {
	printf(" | planes=%u", p->planeCount);
	for (uint32_t i = 0; i < p->planeCount; i++)
		printf(" [p%u px=%u row=%u off=%td]", i, p->planes[i].pixelStride, p->planes[i].rowStride,
		       (const char *)p->planes[i].data - (const char *)p->planes[0].data);
}

static void try_combo(const struct combo *c, uint32_t w, uint32_t h) {
	AHardwareBuffer_Desc want = {.width = w, .height = h, .layers = 1, .format = c->format, .usage = c->usage};
	if (c->format == AHARDWAREBUFFER_FORMAT_BLOB) {
		want.width = w * h * 3 / 2;
		want.height = 1;
	}
	AHardwareBuffer *b = NULL;
	int r = AHardwareBuffer_allocate(&want, &b);
	if (r) {
		printf("ALLOC FAIL %s %ux%u fmt=0x%x | allocate r=%d\n", c->name, want.width, want.height, c->format, r);
		return;
	}
	AHardwareBuffer_Desc got;
	AHardwareBuffer_describe(b, &got);
	printf("ALLOC ok %s %ux%u fmt=0x%x stride=%u", c->name, got.width, got.height, got.format, got.stride);
	uint64_t access = (c->usage & CPU_W) ? CPU_W : CPU_R;
	AHardwareBuffer_Planes p;
	r = AHardwareBuffer_lockPlanes(b, access, -1, NULL, &p);
	if (r) {
		printf(" | lockPlanes r=%d", r);
	} else {
		print_planes(&p);
		if (access == CPU_W) memset(p.planes[0].data, 0x80, 64);
		AHardwareBuffer_unlock(b, NULL);
	}
	if (c->format == FORMAT_YV12) {
		void *data = NULL;
		r = AHardwareBuffer_lock(b, access, -1, NULL, &data);
		printf(" | lock r=%d", r);
		if (!r) AHardwareBuffer_unlock(b, NULL);
	}
	printf("\n");
	AHardwareBuffer_release(b);
}

static int gralloc(int argc, char **) {
	if (argc) return 2;
	for (size_t s = 0; s < sizeof sizes / sizeof sizes[0]; s++)
		for (size_t i = 0; i < sizeof combos / sizeof combos[0]; i++) try_combo(&combos[i], sizes[s][0], sizes[s][1]);
	return 0;
}

#define V4L2_DEVICE "/dev/video0"
#define V4L2_BUFFERS 4
#define V4L2_WAIT_MS 5000
#define V4L2_FPS 30
#define COLOUR_NAMES 7

static const char *const colour_names[COLOUR_NAMES] = {"red", "green", "blue", "white", "magenta", "cyan", "other"};

struct v4l2_cap {
	int fd;
	uint32_t pixfmt, width, height, stride;
	void *maps[V4L2_BUFFERS];
	size_t lengths[V4L2_BUFFERS];
};

struct yuv {
	int y, u, v;
};

static int64_t now_ms(void) {
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

static int xioctl(int fd, unsigned long request, void *arg) {
	int r;
	do r = ioctl(fd, request, arg);
	while (r < 0 && errno == EINTR);
	return r;
}

static bool pixfmt_from_name(const char *name, uint32_t *out) {
	if (!strcmp(name, "NV12")) *out = V4L2_PIX_FMT_NV12;
	else if (!strcmp(name, "I420")) *out = V4L2_PIX_FMT_YUV420;
	else if (!strcmp(name, "YUYV")) *out = V4L2_PIX_FMT_YUYV;
	else return false;
	return true;
}

static struct yuv sample(const struct v4l2_cap *c, const uint8_t *f, uint32_t x, uint32_t y) {
	const uint8_t *y_plane = f;
	switch (c->pixfmt) {
	case V4L2_PIX_FMT_NV12: {
		const uint8_t *uv = f + (size_t)c->stride * c->height + (size_t)(y / 2) * c->stride + (x / 2) * 2;
		return (struct yuv){y_plane[(size_t)y * c->stride + x], uv[0], uv[1]};
	}
	case V4L2_PIX_FMT_YUV420: {
		size_t cs = c->stride / 2, cb = (size_t)c->stride * c->height, o = (size_t)(y / 2) * cs + x / 2;
		return (struct yuv){y_plane[(size_t)y * c->stride + x], f[cb + o], f[cb + cs * (c->height / 2) + o]};
	}
	default: {
		const uint8_t *px = f + (size_t)y * c->stride + (x / 2) * 4;
		return (struct yuv){px[(x & 1) ? 2 : 0], px[1], px[3]};
	}
	}
}

static int clamp255(double v) {
	return v < 0 ? 0 : v > 255 ? 255 : (int)v;
}

static int colour_of_rgb(int r, int g, int b) {
	bool hi_r = r > 128, hi_g = g > 128, hi_b = b > 128;
	if (hi_r && hi_g && hi_b) return 3;
	if (hi_r && !hi_g && !hi_b) return 0;
	if (!hi_r && hi_g && !hi_b) return 1;
	if (!hi_r && !hi_g && hi_b) return 2;
	if (hi_r && !hi_g && hi_b) return 4;
	if (!hi_r && hi_g && hi_b) return 5;
	return 6;
}

static int colour_of(struct yuv p) {
	double yy = 1.164 * (p.y - 16);
	return colour_of_rgb(clamp255(yy + 1.596 * (p.v - 128)), clamp255(yy - 0.813 * (p.v - 128) - 0.392 * (p.u - 128)),
	                     clamp255(yy + 2.017 * (p.u - 128)));
}

static void centres(const struct v4l2_cap *c, uint32_t xs[4], uint32_t ys[4]) {
	for (int i = 0; i < 4; i++) {
		xs[i] = c->width * (i & 1 ? 3 : 1) / 4;
		ys[i] = c->height * (i & 2 ? 3 : 1) / 4;
	}
}

static uint8_t luma_at(const struct v4l2_cap *c, const uint8_t *f, uint32_t x, uint32_t y) {
	return c->pixfmt == V4L2_PIX_FMT_YUYV ? f[(size_t)y * c->stride + x * 2] : f[(size_t)y * c->stride + x];
}

static bool luma_differs(const struct v4l2_cap *c, const uint8_t *a, const uint8_t *b) {
	for (uint32_t y = 0; y < c->height; y++)
		for (uint32_t x = 0; x < c->width; x++)
			if (luma_at(c, a, x, y) != luma_at(c, b, x, y)) return true;
	return false;
}

static bool v4l2_open_stream(struct v4l2_cap *c) {
	c->fd = open(V4L2_DEVICE, O_RDWR);
	if (c->fd < 0) {
		perror("open " V4L2_DEVICE);
		return false;
	}
	struct v4l2_capability cap = {};
	if (xioctl(c->fd, VIDIOC_QUERYCAP, &cap) < 0) {
		perror("VIDIOC_QUERYCAP");
		return false;
	}
	printf("CAP driver=%s card=%s caps=0x%x\n", cap.driver, cap.card, cap.device_caps);
	for (uint32_t i = 0;; i++) {
		struct v4l2_fmtdesc d = {.index = i, .type = V4L2_BUF_TYPE_VIDEO_CAPTURE};
		if (xioctl(c->fd, VIDIOC_ENUM_FMT, &d) < 0) break;
		printf("FMT %.4s %s\n", (const char *)&d.pixelformat, d.description);
	}
	struct v4l2_format fmt = {.type = V4L2_BUF_TYPE_VIDEO_CAPTURE};
	fmt.fmt.pix.width = c->width;
	fmt.fmt.pix.height = c->height;
	fmt.fmt.pix.pixelformat = c->pixfmt;
	fmt.fmt.pix.field = V4L2_FIELD_NONE;
	if (xioctl(c->fd, VIDIOC_S_FMT, &fmt) < 0) {
		perror("VIDIOC_S_FMT");
		return false;
	}
	if (fmt.fmt.pix.pixelformat != c->pixfmt || fmt.fmt.pix.width != c->width || fmt.fmt.pix.height != c->height) {
		fprintf(stderr, "driver changed the format to %.4s %ux%u\n", (const char *)&fmt.fmt.pix.pixelformat, fmt.fmt.pix.width,
		        fmt.fmt.pix.height);
		return false;
	}
	c->stride = fmt.fmt.pix.bytesperline;
	struct v4l2_streamparm parm = {.type = V4L2_BUF_TYPE_VIDEO_CAPTURE};
	parm.parm.capture.timeperframe = (struct v4l2_fract){1, V4L2_FPS};
	if (xioctl(c->fd, VIDIOC_S_PARM, &parm) < 0) {
		perror("VIDIOC_S_PARM");
		return false;
	}
	struct v4l2_requestbuffers req = {.count = V4L2_BUFFERS, .type = V4L2_BUF_TYPE_VIDEO_CAPTURE, .memory = V4L2_MEMORY_MMAP};
	if (xioctl(c->fd, VIDIOC_REQBUFS, &req) < 0 || req.count != V4L2_BUFFERS) {
		perror("VIDIOC_REQBUFS");
		return false;
	}
	for (uint32_t i = 0; i < V4L2_BUFFERS; i++) {
		struct v4l2_buffer b = {.index = i, .type = V4L2_BUF_TYPE_VIDEO_CAPTURE, .memory = V4L2_MEMORY_MMAP};
		if (xioctl(c->fd, VIDIOC_QUERYBUF, &b) < 0) {
			perror("VIDIOC_QUERYBUF");
			return false;
		}
		c->lengths[i] = b.length;
		c->maps[i] = mmap(NULL, b.length, PROT_READ | PROT_WRITE, MAP_SHARED, c->fd, b.m.offset);
		if (c->maps[i] == MAP_FAILED) {
			perror("mmap");
			return false;
		}
		if (xioctl(c->fd, VIDIOC_QBUF, &b) < 0) {
			perror("VIDIOC_QBUF");
			return false;
		}
	}
	return true;
}

static const char *ts_flags_name(uint32_t flags) {
	switch (flags & V4L2_BUF_FLAG_TIMESTAMP_MASK) {
	case V4L2_BUF_FLAG_TIMESTAMP_MONOTONIC: return "monotonic";
	case V4L2_BUF_FLAG_TIMESTAMP_COPY: return "copy";
	default: return "unknown";
	}
}

static int v4l2(int argc, char **argv) {
	struct v4l2_cap c = {.fd = -1};
	if (argc != 4 || !pixfmt_from_name(argv[0], &c.pixfmt)) return 2;
	c.width = (uint32_t)atoi(argv[1]);
	c.height = (uint32_t)atoi(argv[2]);
	int frames = atoi(argv[3]);
	if (!c.width || !c.height || frames < 1) return 2;
	if (!v4l2_open_stream(&c)) return 1;

	enum v4l2_buf_type type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
	int64_t started = now_ms(), first = -1, last = -1;
	if (xioctl(c.fd, VIDIOC_STREAMON, &type) < 0) {
		perror("VIDIOC_STREAMON");
		return 1;
	}
	size_t frame_len = c.lengths[0];
	uint8_t *previous = malloc(frame_len), *latest = malloc(frame_len);
	if (!previous || !latest) return 1;
	bool seen[COLOUR_NAMES] = {};
	int changed = 0, got = 0;
	const char *ts_name = "unknown";
	uint32_t xs[4], ys[4];
	centres(&c, xs, ys);
	for (; got < frames; got++) {
		struct pollfd pfd = {.fd = c.fd, .events = POLLIN};
		if (poll(&pfd, 1, V4L2_WAIT_MS) <= 0) {
			fprintf(stderr, "no frame within %d ms (got %d of %d)\n", V4L2_WAIT_MS, got, frames);
			break;
		}
		struct v4l2_buffer b = {.type = V4L2_BUF_TYPE_VIDEO_CAPTURE, .memory = V4L2_MEMORY_MMAP};
		if (xioctl(c.fd, VIDIOC_DQBUF, &b) < 0) {
			perror("VIDIOC_DQBUF");
			break;
		}
		last = now_ms() - started;
		if (first < 0) {
			first = last;
			ts_name = ts_flags_name(b.flags);
		}
		memcpy(latest, c.maps[b.index], frame_len);
		xioctl(c.fd, VIDIOC_QBUF, &b);
		if (got > 0 && luma_differs(&c, latest, previous)) changed++;
		int names[4];
		for (int i = 0; i < 4; i++) names[i] = colour_of(sample(&c, latest, xs[i], ys[i]));
		if (names[0] == names[1] && names[1] == names[2] && names[2] == names[3]) seen[names[0]] = true;
		uint8_t *swap = previous;
		previous = latest;
		latest = swap;
	}
	xioctl(c.fd, VIDIOC_STREAMOFF, &type);
	if (got < frames) return 1;
	double fps = got > 1 && last > first ? (got - 1) * 1000.0 / (double)(last - first) : 0;
	printf("V4L2 %ux%u first=%lld fps=%.1f\n", c.width, c.height, (long long)first, fps);
	printf("TSFLAGS %s\n", ts_name);
	printf("CHANGED %d\n", changed);
	printf("UNIFORM_COLORS");
	for (int i = 0; i < COLOUR_NAMES; i++)
		if (seen[i]) printf(" %s", colour_names[i]);
	printf("\n");
	for (int i = 0; i < 4; i++) {
		struct yuv p = sample(&c, previous, xs[i], ys[i]);
		printf("PIX %u,%u Y=%d U=%d V=%d\n", xs[i], ys[i], p.y, p.u, p.v);
	}
	return 0;
}

static const char *facing_name(uint8_t facing) {
	switch (facing) {
	case ACAMERA_LENS_FACING_BACK: return "back";
	case ACAMERA_LENS_FACING_FRONT: return "front";
	default: return "external";
	}
}

static bool entry_of(const ACameraMetadata *m, uint32_t tag, ACameraMetadata_const_entry *e) {
	return ACameraMetadata_getConstEntry(m, tag, e) == ACAMERA_OK && e->count > 0;
}

static bool print_camera(ACameraManager *manager, const char *id) {
	ACameraMetadata *chars = NULL;
	camera_status_t s = ACameraManager_getCameraCharacteristics(manager, id, &chars);
	if (s != ACAMERA_OK) {
		fprintf(stderr, "ACameraManager_getCameraCharacteristics %s: %d\n", id, s);
		return false;
	}
	ACameraMetadata_const_entry facing, level, orientation, streams;
	bool ok = entry_of(chars, ACAMERA_LENS_FACING, &facing) && entry_of(chars, ACAMERA_INFO_SUPPORTED_HARDWARE_LEVEL, &level) &&
	          entry_of(chars, ACAMERA_SENSOR_ORIENTATION, &orientation) &&
	          entry_of(chars, ACAMERA_SCALER_AVAILABLE_STREAM_CONFIGURATIONS, &streams);
	if (ok) {
		printf("CAMERA %s facing=%s level=%d orientation=%d\n", id, facing_name(facing.data.u8[0]), level.data.u8[0],
		       orientation.data.i32[0]);
		for (uint32_t i = 0; i + 3 < streams.count; i += 4)
			if (streams.data.i32[i + 3] == ACAMERA_SCALER_AVAILABLE_STREAM_CONFIGURATIONS_OUTPUT)
				printf("STREAM %s fmt=0x%x %dx%d\n", id, (unsigned)streams.data.i32[i], streams.data.i32[i + 1],
				       streams.data.i32[i + 2]);
	} else {
		fprintf(stderr, "camera %s: missing facing, level, orientation or stream configurations\n", id);
	}
	ACameraMetadata_free(chars);
	return ok;
}

static int list(int argc, char **) {
	if (argc) return 2;
	ACameraManager *manager = ACameraManager_create();
	ACameraIdList *ids = NULL;
	camera_status_t s = ACameraManager_getCameraIdList(manager, &ids);
	if (s != ACAMERA_OK) {
		fprintf(stderr, "ACameraManager_getCameraIdList: %d\n", s);
		ACameraManager_delete(manager);
		return 1;
	}
	bool ok = true;
	for (int i = 0; i < ids->numCameras; i++) ok = print_camera(manager, ids->cameraIds[i]) && ok;
	ACameraManager_deleteCameraIdList(ids);
	ACameraManager_delete(manager);
	return ok ? 0 : 1;
}

#define CAPTURE_MAX_IMAGES 4
#define CAPTURE_WAIT_MS 10000
#define CAPTURE_FRAME_MS 100
#define CAPTURE_POLL_US 10000
#define MARKER_LUMA 28
#define CONTENT_LUMA 32
#define CONTENT_STEP 8
#define JPEG_MAX_IMAGES 2

struct point {
	double x, y;
};

static struct point sensor_of(struct point upright, int orientation) {
	switch (orientation) {
	case 90: return (struct point){upright.y, 1 - upright.x};
	case 180: return (struct point){1 - upright.x, 1 - upright.y};
	case 270: return (struct point){1 - upright.y, upright.x};
	default: return upright;
	}
}

static struct point upright_of(struct point sensor, int orientation) {
	switch (orientation) {
	case 90: return (struct point){1 - sensor.y, sensor.x};
	case 180: return (struct point){1 - sensor.x, 1 - sensor.y};
	case 270: return (struct point){sensor.y, 1 - sensor.x};
	default: return sensor;
	}
}

static const struct point upright_centres[4] = {{0.25, 0.25}, {0.75, 0.25}, {0.25, 0.75}, {0.75, 0.75}};

static uint32_t pixel_of(double v, uint32_t size) {
	uint32_t p = (uint32_t)(v * size);
	return p < size ? p : size - 1;
}

struct frame {
	uint32_t width, height;
	uint8_t *y, *u, *v;
};

static struct yuv frame_at(const struct frame *f, uint32_t x, uint32_t y) {
	size_t c = (size_t)(y / 2) * (f->width / 2) + x / 2;
	return (struct yuv){f->y[(size_t)y * f->width + x], f->u[c], f->v[c]};
}

static void print_upright(const char *label, const int colours[4]) {
	printf("%s %s %s %s %s\n", label, colour_names[colours[0]], colour_names[colours[1]], colour_names[colours[2]],
	       colour_names[colours[3]]);
}

static void print_frame_upright(const char *label, const struct frame *f, int orientation) {
	int colours[4];
	for (int i = 0; i < 4; i++) {
		struct point s = sensor_of(upright_centres[i], orientation);
		colours[i] = colour_of(frame_at(f, pixel_of(s.x, f->width), pixel_of(s.y, f->height)));
	}
	print_upright(label, colours);
}

static void print_marker(const struct frame *f, int orientation) {
	double sx = 0, sy = 0;
	size_t n = 0;
	for (uint32_t y = 0; y < f->height; y++)
		for (uint32_t x = 0; x < f->width; x++)
			if (f->y[(size_t)y * f->width + x] < MARKER_LUMA) {
				sx += (x + 0.5) / f->width;
				sy += (y + 0.5) / f->height;
				n++;
			}
	if (!n) {
		printf("MARKER none\n");
		return;
	}
	struct point m = upright_of((struct point){sx / n, sy / n}, orientation);
	printf("MARKER %.3f %.3f\n", m.x, m.y);
}

struct gl {
	EGLDisplay display;
	EGLContext context;
	EGLSurface surface;
	PFNEGLGETNATIVECLIENTBUFFERANDROIDPROC client_buffer;
	PFNEGLCREATEIMAGEKHRPROC create_image;
	PFNEGLDESTROYIMAGEKHRPROC destroy_image;
	PFNGLEGLIMAGETARGETTEXTURE2DOESPROC image_target;
};

static bool gl_begin(struct gl *g) {
	g->display = eglGetDisplay(EGL_DEFAULT_DISPLAY);
	if (g->display == EGL_NO_DISPLAY || !eglInitialize(g->display, NULL, NULL)) {
		fprintf(stderr, "eglInitialize: 0x%x\n", eglGetError());
		return false;
	}
	const EGLint config_attrs[] = {EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT, EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RED_SIZE, 8,
	                               EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8, EGL_NONE};
	EGLConfig config;
	EGLint configs = 0;
	if (!eglChooseConfig(g->display, config_attrs, &config, 1, &configs) || configs < 1) {
		fprintf(stderr, "eglChooseConfig: 0x%x\n", eglGetError());
		return false;
	}
	const EGLint context_attrs[] = {EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE};
	g->context = eglCreateContext(g->display, config, EGL_NO_CONTEXT, context_attrs);
	const EGLint surface_attrs[] = {EGL_WIDTH, 1, EGL_HEIGHT, 1, EGL_NONE};
	g->surface = eglCreatePbufferSurface(g->display, config, surface_attrs);
	if (g->context == EGL_NO_CONTEXT || g->surface == EGL_NO_SURFACE ||
	    !eglMakeCurrent(g->display, g->surface, g->surface, g->context)) {
		fprintf(stderr, "EGL context: 0x%x\n", eglGetError());
		return false;
	}
	g->client_buffer = (PFNEGLGETNATIVECLIENTBUFFERANDROIDPROC)eglGetProcAddress("eglGetNativeClientBufferANDROID");
	g->create_image = (PFNEGLCREATEIMAGEKHRPROC)eglGetProcAddress("eglCreateImageKHR");
	g->destroy_image = (PFNEGLDESTROYIMAGEKHRPROC)eglGetProcAddress("eglDestroyImageKHR");
	g->image_target = (PFNGLEGLIMAGETARGETTEXTURE2DOESPROC)eglGetProcAddress("glEGLImageTargetTexture2DOES");
	if (!g->client_buffer || !g->create_image || !g->destroy_image || !g->image_target) {
		fprintf(stderr, "EGL image functions missing\n");
		return false;
	}
	return true;
}

static void gl_end(struct gl *g) {
	if (g->display == EGL_NO_DISPLAY) return;
	eglMakeCurrent(g->display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
	if (g->surface != EGL_NO_SURFACE) eglDestroySurface(g->display, g->surface);
	if (g->context != EGL_NO_CONTEXT) eglDestroyContext(g->display, g->context);
	eglTerminate(g->display);
}

static GLuint gl_shader(GLenum type, const char *source) {
	GLuint shader = glCreateShader(type);
	glShaderSource(shader, 1, &source, NULL);
	glCompileShader(shader);
	GLint compiled = 0;
	glGetShaderiv(shader, GL_COMPILE_STATUS, &compiled);
	if (!compiled) {
		char log[512] = "";
		glGetShaderInfoLog(shader, sizeof log, NULL, log);
		fprintf(stderr, "shader: %s\n", log);
	}
	return shader;
}

static const char gl_vertex[] = "attribute vec2 pos;\n"
                                "varying vec2 tc;\n"
                                "void main() { tc = pos * 0.5 + 0.5; gl_Position = vec4(pos, 0.0, 1.0); }\n";
static const char gl_fragment[] = "#extension GL_OES_EGL_image_external : require\n"
                                  "precision mediump float;\n"
                                  "uniform samplerExternalOES tex;\n"
                                  "varying vec2 tc;\n"
                                  "void main() { gl_FragColor = texture2D(tex, tc); }\n";

static bool gl_read(const struct gl *g, AHardwareBuffer *buffer, uint32_t width, uint32_t height, uint8_t *rgba) {
	const EGLint image_attrs[] = {EGL_IMAGE_PRESERVED_KHR, EGL_TRUE, EGL_NONE};
	EGLImageKHR image =
		g->create_image(g->display, EGL_NO_CONTEXT, EGL_NATIVE_BUFFER_ANDROID, g->client_buffer(buffer), image_attrs);
	if (image == EGL_NO_IMAGE_KHR) {
		fprintf(stderr, "eglCreateImageKHR: 0x%x\n", eglGetError());
		return false;
	}
	GLuint textures[2], framebuffer;
	glGenTextures(2, textures);
	glBindTexture(GL_TEXTURE_EXTERNAL_OES, textures[0]);
	glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
	glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
	glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
	glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
	g->image_target(GL_TEXTURE_EXTERNAL_OES, (GLeglImageOES)image);
	glBindTexture(GL_TEXTURE_2D, textures[1]);
	glTexStorage2D(GL_TEXTURE_2D, 1, GL_RGBA8, (GLsizei)width, (GLsizei)height);
	glGenFramebuffers(1, &framebuffer);
	glBindFramebuffer(GL_FRAMEBUFFER, framebuffer);
	glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, textures[1], 0);
	bool ok = glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
	GLuint program = glCreateProgram();
	GLuint vertex = gl_shader(GL_VERTEX_SHADER, gl_vertex), fragment = gl_shader(GL_FRAGMENT_SHADER, gl_fragment);
	glAttachShader(program, vertex);
	glAttachShader(program, fragment);
	glLinkProgram(program);
	GLint linked = 0;
	glGetProgramiv(program, GL_LINK_STATUS, &linked);
	if (ok && linked) {
		static const GLfloat quad[] = {-1, -1, 1, -1, -1, 1, 1, 1};
		glUseProgram(program);
		glActiveTexture(GL_TEXTURE0);
		glBindTexture(GL_TEXTURE_EXTERNAL_OES, textures[0]);
		glUniform1i(glGetUniformLocation(program, "tex"), 0);
		GLint pos = glGetAttribLocation(program, "pos");
		glBindBuffer(GL_ARRAY_BUFFER, 0);
		glVertexAttribPointer((GLuint)pos, 2, GL_FLOAT, GL_FALSE, 0, quad);
		glEnableVertexAttribArray((GLuint)pos);
		glViewport(0, 0, (GLsizei)width, (GLsizei)height);
		glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
		glPixelStorei(GL_PACK_ALIGNMENT, 1);
		glReadPixels(0, 0, (GLsizei)width, (GLsizei)height, GL_RGBA, GL_UNSIGNED_BYTE, rgba);
	}
	GLenum error = glGetError();
	if (!ok || !linked || error != GL_NO_ERROR)
		fprintf(stderr, "GL read: framebuffer %s, program %s, error 0x%x\n", ok ? "complete" : "incomplete",
		        linked ? "linked" : "not linked", error);
	glDeleteProgram(program);
	glDeleteShader(vertex);
	glDeleteShader(fragment);
	glDeleteFramebuffers(1, &framebuffer);
	glDeleteTextures(2, textures);
	g->destroy_image(g->display, image);
	return ok && linked && error == GL_NO_ERROR;
}

static bool print_gpu_upright(const char *label, AHardwareBuffer *buffer, int orientation) {
	AHardwareBuffer_Desc desc;
	AHardwareBuffer_describe(buffer, &desc);
	uint8_t *rgba = malloc((size_t)desc.width * desc.height * 4);
	struct gl g = {.display = EGL_NO_DISPLAY, .context = EGL_NO_CONTEXT, .surface = EGL_NO_SURFACE};
	bool ok = rgba && gl_begin(&g) && gl_read(&g, buffer, desc.width, desc.height, rgba);
	gl_end(&g);
	if (ok) {
		int colours[4];
		for (int i = 0; i < 4; i++) {
			struct point s = sensor_of(upright_centres[i], orientation);
			const uint8_t *px = rgba + ((size_t)pixel_of(s.y, desc.height) * desc.width + pixel_of(s.x, desc.width)) * 4;
			colours[i] = colour_of_rgb(px[0], px[1], px[2]);
		}
		print_upright(label, colours);
	}
	free(rgba);
	return ok;
}

static const uint8_t sensor_quadrants_90[2][2][3] = {{{0, 255, 0}, {255, 255, 255}}, {{255, 0, 0}, {0, 0, 255}}};

static int eglself(int argc, char **) {
	if (argc) return 2;
	AHardwareBuffer_Desc want = {.width = 640, .height = 480, .layers = 1, .format = AHARDWAREBUFFER_FORMAT_R8G8B8A8_UNORM,
	                             .usage = CPU_W | GPU_TEX};
	AHardwareBuffer *buffer = NULL;
	int r = AHardwareBuffer_allocate(&want, &buffer);
	if (r) {
		fprintf(stderr, "AHardwareBuffer_allocate: %d\n", r);
		return 1;
	}
	AHardwareBuffer_Desc desc;
	AHardwareBuffer_describe(buffer, &desc);
	uint8_t *data = NULL;
	r = AHardwareBuffer_lock(buffer, CPU_W, -1, NULL, (void **)&data);
	if (r) {
		fprintf(stderr, "AHardwareBuffer_lock: %d\n", r);
		AHardwareBuffer_release(buffer);
		return 1;
	}
	for (uint32_t y = 0; y < desc.height; y++)
		for (uint32_t x = 0; x < desc.width; x++) {
			const uint8_t *c = sensor_quadrants_90[y >= desc.height / 2][x >= desc.width / 2];
			uint8_t *px = data + ((size_t)y * desc.stride + x) * 4;
			px[0] = c[0];
			px[1] = c[1];
			px[2] = c[2];
			px[3] = 255;
		}
	AHardwareBuffer_unlock(buffer, NULL);
	bool ok = print_gpu_upright("EGLSELF", buffer, 90);
	AHardwareBuffer_release(buffer);
	return ok ? 0 : 1;
}

struct reader_state {
	pthread_mutex_t lock;
	bool closing, content;
	int target, count;
	int64_t first_ms, last_ms;
	int64_t *timestamps;
	struct frame last;
	AImage *kept;
	uint8_t *blob;
	int blob_length;
};

static bool has_content(const struct frame *f) {
	for (uint32_t y = 0; y < f->height; y += CONTENT_STEP)
		for (uint32_t x = 0; x < f->width; x += CONTENT_STEP)
			if (f->y[(size_t)y * f->width + x] > CONTENT_LUMA) return true;
	return false;
}

static void copy_frame(struct frame *f, AImage *image) {
	uint8_t *planes[3];
	int lengths[3], rows[3], steps[3];
	for (int i = 0; i < 3; i++) {
		AImage_getPlaneData(image, i, &planes[i], &lengths[i]);
		AImage_getPlaneRowStride(image, i, &rows[i]);
		AImage_getPlanePixelStride(image, i, &steps[i]);
	}
	for (uint32_t y = 0; y < f->height; y++) memcpy(f->y + (size_t)y * f->width, planes[0] + (size_t)y * rows[0], f->width);
	for (uint32_t y = 0; y < f->height / 2; y++)
		for (uint32_t x = 0; x < f->width / 2; x++) {
			size_t o = (size_t)y * (f->width / 2) + x;
			f->u[o] = planes[1][(size_t)y * rows[1] + (size_t)x * steps[1]];
			f->v[o] = planes[2][(size_t)y * rows[2] + (size_t)x * steps[2]];
		}
}

static void on_yuv_image(void *context, AImageReader *reader) {
	struct reader_state *s = context;
	AImage *image = NULL;
	pthread_mutex_lock(&s->lock);
	if (!s->closing && AImageReader_acquireNextImage(reader, &image) == AMEDIA_OK) {
		if (s->count < s->target) {
			int64_t ts = 0;
			AImage_getTimestamp(image, &ts);
			s->last_ms = now_ms();
			if (!s->count) s->first_ms = s->last_ms;
			s->timestamps[s->count++] = ts;
		}
		if (s->count == s->target && !s->content) {
			copy_frame(&s->last, image);
			s->content = has_content(&s->last);
		}
		AImage_delete(image);
	}
	pthread_mutex_unlock(&s->lock);
}

static void on_jpeg_image(void *context, AImageReader *reader) {
	struct reader_state *s = context;
	int64_t available = now_ms();
	AImage *image = NULL;
	pthread_mutex_lock(&s->lock);
	if (!s->closing && AImageReader_acquireNextImage(reader, &image) == AMEDIA_OK) {
		uint8_t *data = NULL;
		int length = 0;
		if (!s->count++ && AImage_getPlaneData(image, 0, &data, &length) == AMEDIA_OK && length > 0 &&
		    (s->blob = malloc((size_t)length))) {
			memcpy(s->blob, data, (size_t)length);
			s->blob_length = length;
			s->last_ms = available;
		}
		AImage_delete(image);
	}
	pthread_mutex_unlock(&s->lock);
}

static void on_private_image(void *context, AImageReader *reader) {
	struct reader_state *s = context;
	AImage *image = NULL;
	pthread_mutex_lock(&s->lock);
	if (!s->closing && AImageReader_acquireNextImage(reader, &image) == AMEDIA_OK) {
		if (s->count < s->target && ++s->count == s->target)
			s->kept = image;
		else
			AImage_delete(image);
	}
	pthread_mutex_unlock(&s->lock);
}

static void on_device_disconnected(void *, ACameraDevice *) {
	fprintf(stderr, "camera disconnected\n");
}

static void on_device_error(void *, ACameraDevice *, int error) {
	fprintf(stderr, "camera error %d\n", error);
}

static void on_session_state(void *, ACameraCaptureSession *) {}

struct capture_config {
	uint32_t width, height, jpeg_width, jpeg_height;
	int32_t jpeg_orientation;
	bool private_;
	const char *save;
	AImageReader *yuv, *gpu, *jpeg;
	struct reader_state yuv_state, gpu_state, jpeg_state;
	ACaptureSessionOutputContainer *outputs;
	ACaptureSessionOutput *yuv_output, *gpu_output, *jpeg_output;
	ACameraOutputTarget *yuv_target, *gpu_target, *jpeg_target;
	ACaptureRequest *request, *still;
	ACameraCaptureSession *session;
};

static bool reader_begin(struct reader_state *s, int target, uint32_t width, uint32_t height) {
	pthread_mutex_init(&s->lock, NULL);
	s->target = target;
	s->timestamps = calloc((size_t)target, sizeof *s->timestamps);
	s->last = (struct frame){width, height, malloc((size_t)width * height), malloc((size_t)width * height / 4),
	                         malloc((size_t)width * height / 4)};
	return s->timestamps && s->last.y && s->last.u && s->last.v;
}

static void reader_reset(struct reader_state *s) {
	pthread_mutex_lock(&s->lock);
	s->count = 0;
	s->content = false;
	s->first_ms = s->last_ms = 0;
	if (s->kept) AImage_delete(s->kept);
	s->kept = NULL;
	pthread_mutex_unlock(&s->lock);
}

// AImageReader_delete holds the reader's lock while it waits for the callback
// thread, so a callback still inside the reader then deadlocks. Once closing is
// set under this lock, callbacks leave the reader alone.
static void reader_close(struct reader_state *s) {
	pthread_mutex_lock(&s->lock);
	s->closing = true;
	if (s->kept) AImage_delete(s->kept);
	s->kept = NULL;
	pthread_mutex_unlock(&s->lock);
}

static int reader_count(struct reader_state *s) {
	pthread_mutex_lock(&s->lock);
	int count = s->count;
	pthread_mutex_unlock(&s->lock);
	return count;
}

static bool reader_ready(struct reader_state *s, int frames, bool content) {
	pthread_mutex_lock(&s->lock);
	bool ready = s->count >= frames && (!content || s->content);
	pthread_mutex_unlock(&s->lock);
	return ready;
}

static ACameraCaptureSession_stateCallbacks session_callbacks = {
	.onClosed = on_session_state, .onReady = on_session_state, .onActive = on_session_state};

static bool add_output(struct capture_config *c, AImageReader *reader, ACaptureRequest *request, ACaptureSessionOutput **output,
                       ACameraOutputTarget **target) {
	ANativeWindow *window = NULL;
	return AImageReader_getWindow(reader, &window) == AMEDIA_OK && ACaptureSessionOutput_create(window, output) == ACAMERA_OK &&
	       ACaptureSessionOutputContainer_add(c->outputs, *output) == ACAMERA_OK &&
	       ACameraOutputTarget_create(window, target) == ACAMERA_OK && ACaptureRequest_addTarget(request, *target) == ACAMERA_OK;
}

static bool add_still(struct capture_config *c, ACameraDevice *device) {
	pthread_mutex_init(&c->jpeg_state.lock, NULL);
	if (AImageReader_new((int32_t)c->jpeg_width, (int32_t)c->jpeg_height, AIMAGE_FORMAT_JPEG, JPEG_MAX_IMAGES, &c->jpeg) !=
	    AMEDIA_OK) {
		fprintf(stderr, "AImageReader_new JPEG %ux%u failed\n", c->jpeg_width, c->jpeg_height);
		return false;
	}
	AImageReader_ImageListener listener = {.context = &c->jpeg_state, .onImageAvailable = on_jpeg_image};
	AImageReader_setImageListener(c->jpeg, &listener);
	if (ACameraDevice_createCaptureRequest(device, TEMPLATE_STILL_CAPTURE, &c->still) != ACAMERA_OK ||
	    !add_output(c, c->jpeg, c->still, &c->jpeg_output, &c->jpeg_target) ||
	    ACaptureRequest_setEntry_i32(c->still, ACAMERA_JPEG_ORIENTATION, 1, &c->jpeg_orientation) != ACAMERA_OK) {
		fprintf(stderr, "JPEG output %ux%u failed\n", c->jpeg_width, c->jpeg_height);
		return false;
	}
	return true;
}

static bool config_begin(struct capture_config *c, ACameraDevice *device, int frames) {
	if (!reader_begin(&c->yuv_state, frames, c->width, c->height) || !reader_begin(&c->gpu_state, frames, c->width, c->height))
		return false;
	if (AImageReader_new((int32_t)c->width, (int32_t)c->height, AIMAGE_FORMAT_YUV_420_888, CAPTURE_MAX_IMAGES, &c->yuv) !=
	    AMEDIA_OK) {
		fprintf(stderr, "AImageReader_new YUV %ux%u failed\n", c->width, c->height);
		return false;
	}
	AImageReader_ImageListener yuv_listener = {.context = &c->yuv_state, .onImageAvailable = on_yuv_image};
	AImageReader_setImageListener(c->yuv, &yuv_listener);
	if (ACaptureSessionOutputContainer_create(&c->outputs) != ACAMERA_OK ||
	    ACameraDevice_createCaptureRequest(device, TEMPLATE_PREVIEW, &c->request) != ACAMERA_OK ||
	    !add_output(c, c->yuv, c->request, &c->yuv_output, &c->yuv_target)) {
		fprintf(stderr, "YUV output %ux%u failed\n", c->width, c->height);
		return false;
	}
	if (c->private_) {
		if (AImageReader_newWithUsage((int32_t)c->width, (int32_t)c->height, AIMAGE_FORMAT_PRIVATE, GPU_TEX,
		                              CAPTURE_MAX_IMAGES, &c->gpu) != AMEDIA_OK) {
			fprintf(stderr, "AImageReader_newWithUsage PRIVATE %ux%u failed\n", c->width, c->height);
			return false;
		}
		AImageReader_ImageListener gpu_listener = {.context = &c->gpu_state, .onImageAvailable = on_private_image};
		AImageReader_setImageListener(c->gpu, &gpu_listener);
		if (!add_output(c, c->gpu, c->request, &c->gpu_output, &c->gpu_target)) {
			fprintf(stderr, "PRIVATE output %ux%u failed\n", c->width, c->height);
			return false;
		}
	}
	if (c->jpeg_width && !add_still(c, device)) return false;
	camera_status_t s = ACameraDevice_createCaptureSession(device, c->outputs, &session_callbacks, &c->session);
	if (s != ACAMERA_OK) {
		fprintf(stderr, "ACameraDevice_createCaptureSession %ux%u: %d\n", c->width, c->height, s);
		return false;
	}
	return true;
}

static void config_end(struct capture_config *c) {
	if (c->session) ACameraCaptureSession_close(c->session);
	if (c->yuv_state.timestamps) reader_close(&c->yuv_state);
	if (c->gpu_state.timestamps) reader_close(&c->gpu_state);
	if (c->jpeg) reader_close(&c->jpeg_state);
	if (c->yuv) AImageReader_delete(c->yuv);
	if (c->gpu) AImageReader_delete(c->gpu);
	if (c->jpeg) AImageReader_delete(c->jpeg);
	if (c->request) ACaptureRequest_free(c->request);
	if (c->still) ACaptureRequest_free(c->still);
	if (c->yuv_target) ACameraOutputTarget_free(c->yuv_target);
	if (c->gpu_target) ACameraOutputTarget_free(c->gpu_target);
	if (c->jpeg_target) ACameraOutputTarget_free(c->jpeg_target);
	if (c->yuv_output) ACaptureSessionOutput_free(c->yuv_output);
	if (c->gpu_output) ACaptureSessionOutput_free(c->gpu_output);
	if (c->jpeg_output) ACaptureSessionOutput_free(c->jpeg_output);
	if (c->outputs) ACaptureSessionOutputContainer_free(c->outputs);
	struct reader_state *states[] = {&c->yuv_state, &c->gpu_state, &c->jpeg_state};
	for (size_t i = 0; i < sizeof states / sizeof states[0]; i++) {
		free(states[i]->timestamps);
		free(states[i]->last.y);
		free(states[i]->last.u);
		free(states[i]->last.v);
		free(states[i]->blob);
	}
}

struct jpeg_info {
	uint32_t width, height;
	int orientation;
};

static uint32_t be16(const uint8_t *p) {
	return (uint32_t)p[0] << 8 | p[1];
}

static uint32_t tiff16(const uint8_t *p, bool big) {
	return big ? be16(p) : (uint32_t)p[1] << 8 | p[0];
}

static uint32_t tiff32(const uint8_t *p, bool big) {
	return big ? tiff16(p, true) << 16 | tiff16(p + 2, true) : tiff16(p + 2, false) << 16 | tiff16(p, false);
}

static int exif_orientation(const uint8_t *app1, size_t length) {
	static const uint8_t header[] = {'E', 'x', 'i', 'f', 0, 0};
	if (length < sizeof header + 8 || memcmp(app1, header, sizeof header)) return 0;
	const uint8_t *tiff = app1 + sizeof header;
	size_t size = length - sizeof header;
	bool big = tiff[0] == 'M';
	size_t ifd = tiff32(tiff + 4, big);
	if (ifd + 2 > size) return 0;
	size_t entries = tiff16(tiff + ifd, big);
	for (size_t i = 0; i < entries && ifd + 2 + (i + 1) * 12 <= size; i++) {
		const uint8_t *entry = tiff + ifd + 2 + i * 12;
		if (tiff16(entry, big) == 0x0112) return (int)tiff16(entry + 8, big);
	}
	return 0;
}

static bool jpeg_info_of(const uint8_t *data, size_t length, struct jpeg_info *info) {
	*info = (struct jpeg_info){.orientation = 1};
	if (length < 4 || data[0] != 0xFF || data[1] != 0xD8) return false;
	for (size_t at = 2; at + 4 <= length && data[at] == 0xFF;) {
		uint8_t marker = data[at + 1];
		size_t size = be16(data + at + 2);
		if (size < 2 || at + 2 + size > length) return false;
		const uint8_t *body = data + at + 4;
		int orientation = marker == 0xE1 ? exif_orientation(body, size - 2) : 0;
		if (orientation) info->orientation = orientation;
		bool sof = marker >= 0xC0 && marker <= 0xCF && marker != 0xC4 && marker != 0xC8 && marker != 0xCC;
		if (sof && size >= 7) {
			info->height = be16(body + 1);
			info->width = be16(body + 3);
			return true;
		}
		at += 2 + size;
	}
	return false;
}

static int degrees_of_exif(int orientation) {
	switch (orientation) {
	case 6: return 90;
	case 3: return 180;
	case 8: return 270;
	default: return 0;
	}
}

struct jpeg_failure {
	struct jpeg_error_mgr manager;
	jmp_buf jump;
};

static void on_jpeg_error(j_common_ptr info) {
	char message[JMSG_LENGTH_MAX];
	info->err->format_message(info, message);
	fprintf(stderr, "libjpeg: %s\n", message);
	longjmp(((struct jpeg_failure *)info->err)->jump, 1);
}

static uint8_t *decode_rgb(const uint8_t *data, size_t length, uint32_t *width, uint32_t *height) {
	struct jpeg_decompress_struct d;
	struct jpeg_failure failure;
	uint8_t *volatile rgb = NULL;
	d.err = jpeg_std_error(&failure.manager);
	failure.manager.error_exit = on_jpeg_error;
	if (setjmp(failure.jump)) {
		jpeg_destroy_decompress(&d);
		free(rgb);
		return NULL;
	}
	jpeg_create_decompress(&d);
	jpeg_mem_src(&d, data, (unsigned long)length);
	jpeg_read_header(&d, TRUE);
	d.out_color_space = JCS_RGB;
	jpeg_start_decompress(&d);
	size_t row = (size_t)d.output_width * 3;
	rgb = malloc(row * d.output_height);
	if (!rgb) {
		jpeg_destroy_decompress(&d);
		return NULL;
	}
	while (d.output_scanline < d.output_height) {
		JSAMPROW line = rgb + row * d.output_scanline;
		jpeg_read_scanlines(&d, &line, 1);
	}
	*width = d.output_width;
	*height = d.output_height;
	jpeg_finish_decompress(&d);
	jpeg_destroy_decompress(&d);
	return rgb;
}

static bool save_file(const char *path, const uint8_t *data, size_t length) {
	FILE *f = fopen(path, "wb");
	bool ok = f && fwrite(data, 1, length, f) == length;
	if (f && fclose(f)) ok = false;
	if (!ok) perror(path);
	return ok;
}

static bool print_jpeg_upright(const uint8_t *data, size_t length, int orientation) {
	uint32_t width = 0, height = 0;
	uint8_t *rgb = decode_rgb(data, length, &width, &height);
	if (!rgb) return false;
	int degrees = degrees_of_exif(orientation), colours[4];
	for (int i = 0; i < 4; i++) {
		struct point s = sensor_of(upright_centres[i], degrees);
		const uint8_t *px = rgb + ((size_t)pixel_of(s.y, height) * width + pixel_of(s.x, width)) * 3;
		colours[i] = colour_of_rgb(px[0], px[1], px[2]);
	}
	free(rgb);
	print_upright("JPEG_UPRIGHT", colours);
	return true;
}

static bool print_still(const uint8_t *data, size_t length, int64_t ms, const char *save) {
	struct jpeg_info info;
	if (!jpeg_info_of(data, length, &info)) {
		fprintf(stderr, "JPEG: no SOF in %zu bytes\n", length);
		return false;
	}
	printf("JPEG %ux%u bytes=%zu exifOrientation=%d ms=%lld\n", info.width, info.height, length, info.orientation, (long long)ms);
	if (data[length - 2] != 0xFF || data[length - 1] != 0xD9) {
		fprintf(stderr, "JPEG: %zu bytes do not end with EOI\n", length);
		return false;
	}
	return (!save || save_file(save, data, length)) && print_jpeg_upright(data, length, info.orientation);
}

static bool take_still(struct capture_config *c) {
	struct reader_state *s = &c->jpeg_state;
	int64_t submitted = now_ms();
	camera_status_t r = ACameraCaptureSession_capture(c->session, NULL, 1, &c->still, NULL);
	if (r != ACAMERA_OK) {
		fprintf(stderr, "ACameraCaptureSession_capture: %d\n", r);
		return false;
	}
	while (reader_count(s) < 1 && now_ms() - submitted < CAPTURE_WAIT_MS) usleep(CAPTURE_POLL_US);
	pthread_mutex_lock(&s->lock);
	uint8_t *blob = s->blob;
	size_t length = (size_t)s->blob_length;
	int64_t ms = s->last_ms - submitted;
	s->blob = NULL;
	pthread_mutex_unlock(&s->lock);
	if (!blob) {
		fprintf(stderr, "no JPEG within %d ms\n", CAPTURE_WAIT_MS);
		return false;
	}
	bool ok = print_still(blob, length, ms, c->save);
	free(blob);
	return ok;
}

static int64_t capture_wait_ms(int frames) {
	return CAPTURE_WAIT_MS + (int64_t)frames * CAPTURE_FRAME_MS;
}

static bool start_repeating(struct capture_config *c) {
	reader_reset(&c->yuv_state);
	reader_reset(&c->gpu_state);
	camera_status_t s = ACameraCaptureSession_setRepeatingRequest(c->session, NULL, 1, &c->request, NULL);
	if (s != ACAMERA_OK) fprintf(stderr, "ACameraCaptureSession_setRepeatingRequest: %d\n", s);
	return s == ACAMERA_OK;
}

static bool frames_ready(struct capture_config *c, int frames, bool content) {
	return reader_ready(&c->yuv_state, frames, content) && (!c->private_ || reader_ready(&c->gpu_state, frames, false));
}

static bool frames_arrived(struct capture_config *c, int frames, bool content, int64_t started) {
	while (!frames_ready(c, frames, content))
		if (now_ms() - started < capture_wait_ms(frames))
			usleep(CAPTURE_POLL_US);
		else
			return false;
	return true;
}

static bool run_phase(struct capture_config *c, int phase, int frames, int orientation) {
	printf("PHASE %d %ux%u\n", phase, c->width, c->height);
	int64_t started = now_ms();
	if (!start_repeating(c)) return false;
	bool arrived = frames_arrived(c, frames, true, started);
	bool still = !c->jpeg || (arrived && take_still(c));
	ACameraCaptureSession_stopRepeating(c->session);
	struct reader_state *yuv = &c->yuv_state;
	pthread_mutex_lock(&yuv->lock);
	for (int i = 0; i < yuv->count; i++) printf("FRAME %d ts=%lld\n", i, (long long)yuv->timestamps[i]);
	bool complete = yuv->count == frames && yuv->content && still;
	if (yuv->count > 0) printf("FIRST %lld\n", (long long)(yuv->first_ms - started));
	if (yuv->count > 1 && yuv->last_ms > yuv->first_ms)
		printf("FPS %.1f\n", (yuv->count - 1) * 1000.0 / (double)(yuv->last_ms - yuv->first_ms));
	if (yuv->count == frames && yuv->content) {
		print_frame_upright("UPRIGHT", &yuv->last, orientation);
		print_marker(&yuv->last, orientation);
	} else if (yuv->count == frames) {
		fprintf(stderr, "phase %d: no YUV frame brighter than Y=%d within %lld ms\n", phase, CONTENT_LUMA,
		        (long long)capture_wait_ms(frames));
	} else {
		fprintf(stderr, "phase %d: %d of %d YUV frames within %lld ms\n", phase, yuv->count, frames,
		        (long long)capture_wait_ms(frames));
	}
	pthread_mutex_unlock(&yuv->lock);
	if (c->private_) {
		pthread_mutex_lock(&c->gpu_state.lock);
		AImage *kept = c->gpu_state.kept;
		pthread_mutex_unlock(&c->gpu_state.lock);
		AHardwareBuffer *buffer = NULL;
		if (!kept || AImage_getHardwareBuffer(kept, &buffer) != AMEDIA_OK ||
		    !print_gpu_upright("PRIVATE_UPRIGHT", buffer, orientation)) {
			fprintf(stderr, "phase %d: no PRIVATE frame read through EGL\n", phase);
			complete = false;
		}
	}
	fflush(stdout);
	return complete;
}

static bool parse_size(const char *text, uint32_t *width, uint32_t *height) {
	return sscanf(text, "%ux%u", width, height) == 2 && *width && *height;
}

// cameraserver calls into this process (each AImageReader's buffer queue) from
// its own threads, which only a binder thread pool here can serve. Apps have
// one; an executable starts it with a platform call the NDK does not export.
static bool start_binder_threads(void) {
	void *binder = dlopen("libbinder_ndk.so", RTLD_NOW);
	void (*start)(void) = binder ? (void (*)(void))dlsym(binder, "ABinderProcess_startThreadPool") : NULL;
	if (!start) {
		fprintf(stderr, "ABinderProcess_startThreadPool: %s\n", dlerror());
		return false;
	}
	start();
	return true;
}

static ACameraDevice *open_camera(ACameraManager *manager, const char *id) {
	static ACameraDevice_StateCallbacks callbacks = {.onDisconnected = on_device_disconnected, .onError = on_device_error};
	ACameraDevice *device = NULL;
	camera_status_t s = ACameraManager_openCamera(manager, id, &callbacks, &device);
	if (s == ACAMERA_OK) return device;
	fprintf(stderr, "ACameraManager_openCamera %s: %d\n", id, s);
	return NULL;
}

static int capture(int argc, char **argv) {
	if (argc < 4 || strcmp(argv[2], "--frames")) return 2;
	const char *id = argv[0];
	struct capture_config first = {}, second = {};
	int frames = atoi(argv[3]), pause_ms = 0;
	bool reconfigure = false;
	if (!parse_size(argv[1], &first.width, &first.height) || frames < 1) return 2;
	for (int i = 4; i < argc; i++) {
		if (!strcmp(argv[i], "--private"))
			first.private_ = true;
		else if (!strcmp(argv[i], "--pause") && i + 1 < argc)
			pause_ms = atoi(argv[++i]);
		else if (!strcmp(argv[i], "--reconfigure") && i + 1 < argc && parse_size(argv[i + 1], &second.width, &second.height)) {
			reconfigure = true;
			i++;
		} else if (!strcmp(argv[i], "--jpeg") && i + 1 < argc && parse_size(argv[i + 1], &first.jpeg_width, &first.jpeg_height))
			i++;
		else if (!strcmp(argv[i], "--save") && i + 1 < argc)
			first.save = argv[++i];
		else
			return 2;
	}
	if (pause_ms < 0 || (pause_ms && reconfigure)) return 2;
	if ((first.jpeg_width && (pause_ms || reconfigure)) || (first.save && !first.jpeg_width)) return 2;
	second.private_ = first.private_;
	if (!start_binder_threads()) return 1;

	ACameraManager *manager = ACameraManager_create();
	ACameraMetadata *chars = NULL;
	ACameraMetadata_const_entry orientation;
	if (ACameraManager_getCameraCharacteristics(manager, id, &chars) != ACAMERA_OK ||
	    !entry_of(chars, ACAMERA_SENSOR_ORIENTATION, &orientation)) {
		fprintf(stderr, "camera %s: no SENSOR_ORIENTATION\n", id);
		if (chars) ACameraMetadata_free(chars);
		ACameraManager_delete(manager);
		return 1;
	}
	int degrees = orientation.data.i32[0];
	ACameraMetadata_free(chars);
	first.jpeg_orientation = degrees;
	ACameraDevice *device = open_camera(manager, id);
	bool ok = device && config_begin(&first, device, frames) && run_phase(&first, 1, frames, degrees);
	if (ok && pause_ms) {
		usleep((useconds_t)pause_ms * 1000);
		ok = run_phase(&first, 2, frames, degrees);
	}
	if (ok && reconfigure) {
		ACameraCaptureSession_close(first.session);
		first.session = NULL;
		ok = config_begin(&second, device, frames) && run_phase(&second, 2, frames, degrees);
	}
	config_end(&second);
	config_end(&first);
	if (device) ACameraDevice_close(device);
	ACameraManager_delete(manager);
	return ok ? 0 : 1;
}

static bool stream_briefly(ACameraDevice *device, const char *what, int frames) {
	struct capture_config c = {.width = 640, .height = 480};
	bool ok = config_begin(&c, device, frames) && start_repeating(&c);
	if (ok && !frames_arrived(&c, frames, false, now_ms())) {
		fprintf(stderr, "%s: %d of %d frames at %ux%u\n", what, reader_count(&c.yuv_state), frames, c.width, c.height);
		ok = false;
	}
	config_end(&c);
	return ok;
}

static int cycle(int argc, char **argv) {
	static const char *const ids[] = {"0", "1"};
	int rounds = argc == 1 ? atoi(argv[0]) : 0;
	if (rounds < 1) return 2;
	if (!start_binder_threads()) return 1;
	ACameraManager *manager = ACameraManager_create();
	bool ok = true;
	for (int round = 1; ok && round <= rounds; round++)
		for (size_t i = 0; ok && i < sizeof ids / sizeof ids[0]; i++) {
			char what[32];
			snprintf(what, sizeof what, "round %d camera %s", round, ids[i]);
			ACameraDevice *device = open_camera(manager, ids[i]);
			ok = device && stream_briefly(device, what, 1);
			if (device) ACameraDevice_close(device);
		}
	ACameraManager_delete(manager);
	if (ok) printf("CYCLE ok %d\n", rounds);
	return ok ? 0 : 1;
}

#define BAD_OUTPUTS_MAX 4
#define BAD_MAX_IMAGES 2
#define AFTER_FRAMES 10

static const struct {
	const char *name;
	int32_t format;
	uint32_t width, height;
	int outputs;
} bad_configs[] = {
	{"four-yuv", AIMAGE_FORMAT_YUV_420_888, 320, 240, 4},
	{"two-blob", AIMAGE_FORMAT_JPEG, 640, 480, 2},
};

static void print_rejected(const char *name, camera_status_t query, camera_status_t created) {
	printf("BADCONFIG %s query=%d rejected=", name, query);
	if (created == ACAMERA_ERROR_STREAM_CONFIGURE_FAIL)
		printf("%d\n", query != ACAMERA_OK);
	else if (created == ACAMERA_OK)
		printf("0\n");
	else
		printf("error:%d\n", created);
}

static bool try_bad_config(ACameraDevice *device, size_t which) {
	const char *name = bad_configs[which].name;
	int outputs = bad_configs[which].outputs;
	AImageReader *readers[BAD_OUTPUTS_MAX] = {};
	ACaptureSessionOutput *session_outputs[BAD_OUTPUTS_MAX] = {};
	ACaptureSessionOutputContainer *container = NULL;
	bool ok = ACaptureSessionOutputContainer_create(&container) == ACAMERA_OK;
	for (int i = 0; ok && i < outputs; i++) {
		ANativeWindow *window = NULL;
		ok = AImageReader_new((int32_t)bad_configs[which].width, (int32_t)bad_configs[which].height, bad_configs[which].format,
		                      BAD_MAX_IMAGES, &readers[i]) == AMEDIA_OK &&
		     AImageReader_getWindow(readers[i], &window) == AMEDIA_OK &&
		     ACaptureSessionOutput_create(window, &session_outputs[i]) == ACAMERA_OK &&
		     ACaptureSessionOutputContainer_add(container, session_outputs[i]) == ACAMERA_OK;
	}
	if (ok) {
		ACameraCaptureSession *session = NULL;
		camera_status_t query = ACameraDevice_isSessionConfigurationSupported(device, container);
		camera_status_t created = ACameraDevice_createCaptureSession(device, container, &session_callbacks, &session);
		print_rejected(name, query, created);
		if (session) ACameraCaptureSession_close(session);
	} else {
		fprintf(stderr, "%s: could not build %d outputs\n", name, outputs);
	}
	for (int i = 0; i < outputs; i++) {
		if (session_outputs[i]) ACaptureSessionOutput_free(session_outputs[i]);
		if (readers[i]) AImageReader_delete(readers[i]);
	}
	if (container) ACaptureSessionOutputContainer_free(container);
	fflush(stdout);
	return ok;
}

static int badconfig(int argc, char **) {
	if (argc) return 2;
	if (!start_binder_threads()) return 1;
	ACameraManager *manager = ACameraManager_create();
	ACameraDevice *device = open_camera(manager, "0");
	bool ok = device;
	for (size_t i = 0; ok && i < sizeof bad_configs / sizeof bad_configs[0]; i++) ok = try_bad_config(device, i);
	ok = ok && stream_briefly(device, "after", AFTER_FRAMES);
	if (ok) printf("AFTER ok\n");
	if (device) ACameraDevice_close(device);
	ACameraManager_delete(manager);
	return ok ? 0 : 1;
}

static uint8_t *read_file(const char *path, size_t *length) {
	FILE *f = fopen(path, "rb");
	uint8_t *data = NULL;
	long size = f && !fseek(f, 0, SEEK_END) ? ftell(f) : -1;
	if (size > 0 && !fseek(f, 0, SEEK_SET) && (data = malloc((size_t)size)) && fread(data, 1, (size_t)size, f) == (size_t)size)
		*length = (size_t)size;
	else {
		free(data);
		data = NULL;
		perror(path);
	}
	if (f) fclose(f);
	return data;
}

static int jpeginfo(int argc, char **argv) {
	if (argc != 1) return 2;
	size_t length = 0;
	uint8_t *data = read_file(argv[0], &length);
	if (!data) return 1;
	struct jpeg_info info;
	bool ok = jpeg_info_of(data, length, &info);
	if (ok) {
		printf("%ux%u exif=%d\n", info.width, info.height, info.orientation);
		ok = print_jpeg_upright(data, length, info.orientation);
	} else {
		fprintf(stderr, "%s: no SOF in %zu bytes\n", argv[0], length);
	}
	free(data);
	return ok ? 0 : 1;
}

#define MP4_POLL_US 10000
#define MP4_DECODE_MS 30000
#define COLOR_FORMAT_YUV420_PLANAR 19
#define COLOR_FORMAT_YUV420_SEMIPLANAR 21

struct media {
	int fd;
	AMediaExtractor *extractor;
};

static bool media_open(struct media *m, const char *path) {
	struct stat st;
	m->extractor = NULL;
	m->fd = open(path, O_RDONLY | O_CLOEXEC);
	if (m->fd < 0 || fstat(m->fd, &st)) {
		perror(path);
		if (m->fd >= 0) close(m->fd);
		return false;
	}
	m->extractor = AMediaExtractor_new();
	media_status_t s = AMediaExtractor_setDataSourceFd(m->extractor, m->fd, 0, st.st_size);
	if (s == AMEDIA_OK) return true;
	fprintf(stderr, "%s: AMediaExtractor_setDataSourceFd: %d\n", path, s);
	AMediaExtractor_delete(m->extractor);
	close(m->fd);
	return false;
}

static void media_close(struct media *m) {
	AMediaExtractor_delete(m->extractor);
	close(m->fd);
}

static int mp4info(int argc, char **argv) {
	if (argc != 1) return 2;
	struct media m;
	if (!start_binder_threads() || !media_open(&m, argv[0])) return 1;
	size_t tracks = AMediaExtractor_getTrackCount(m.extractor);
	for (size_t t = 0; t < tracks; t++) {
		AMediaFormat *format = AMediaExtractor_getTrackFormat(m.extractor, t);
		const char *mime = "unknown";
		int64_t duration = -1, first = -1, last = -1, time;
		AMediaFormat_getString(format, AMEDIAFORMAT_KEY_MIME, &mime);
		AMediaFormat_getInt64(format, AMEDIAFORMAT_KEY_DURATION, &duration);
		int samples = 0;
		AMediaExtractor_selectTrack(m.extractor, t);
		AMediaExtractor_seekTo(m.extractor, 0, AMEDIAEXTRACTOR_SEEK_CLOSEST_SYNC);
		for (; (time = AMediaExtractor_getSampleTime(m.extractor)) >= 0; AMediaExtractor_advance(m.extractor)) {
			if (!samples || time < first) first = time;
			if (!samples || time > last) last = time;
			samples++;
		}
		AMediaExtractor_unselectTrack(m.extractor, t);
		printf("TRACK %s durationUs=%lld samples=%d firstUs=%lld lastUs=%lld\n", mime, (long long)duration, samples,
		       (long long)first, (long long)last);
		AMediaFormat_delete(format);
	}
	media_close(&m);
	return tracks ? 0 : 1;
}

struct decoded {
	struct frame frame;
	int64_t us;
};

static bool copy_decoded(struct decoded *d, AMediaFormat *format, const uint8_t *data, size_t size, int64_t us) {
	int32_t color = 0, width = 0, height = 0, stride = 0, slice = 0, left = 0, top = 0, right = -1, bottom = -1;
	AMediaFormat_getInt32(format, AMEDIAFORMAT_KEY_COLOR_FORMAT, &color);
	AMediaFormat_getInt32(format, AMEDIAFORMAT_KEY_WIDTH, &width);
	AMediaFormat_getInt32(format, AMEDIAFORMAT_KEY_HEIGHT, &height);
	if (!AMediaFormat_getInt32(format, AMEDIAFORMAT_KEY_STRIDE, &stride)) stride = width;
	if (!AMediaFormat_getInt32(format, AMEDIAFORMAT_KEY_SLICE_HEIGHT, &slice)) slice = height;
	if (AMediaFormat_getRect(format, AMEDIAFORMAT_KEY_DISPLAY_CROP, &left, &top, &right, &bottom)) {
		width = right - left + 1;
		height = bottom - top + 1;
	}
	bool planar = color == COLOR_FORMAT_YUV420_PLANAR;
	if ((!planar && color != COLOR_FORMAT_YUV420_SEMIPLANAR) || width < 2 || height < 2 ||
	    (size_t)stride * slice * 3 / 2 > size) {
		fprintf(stderr, "decoded frame: color format %d, %dx%d, stride %d, slice height %d, %zu bytes\n", color, width, height,
		        stride, slice, size);
		return false;
	}
	free(d->frame.y);
	free(d->frame.u);
	free(d->frame.v);
	uint32_t w = (uint32_t)width & ~1u, h = (uint32_t)height & ~1u;
	d->frame = (struct frame){w, h, malloc((size_t)w * h), malloc((size_t)w * h / 4), malloc((size_t)w * h / 4)};
	d->us = us;
	if (!d->frame.y || !d->frame.u || !d->frame.v) return false;
	const uint8_t *luma = data + (size_t)top * stride + left;
	const uint8_t *chroma = data + (size_t)stride * slice;
	size_t plane = (size_t)(stride / 2) * (slice / 2);
	for (uint32_t y = 0; y < h; y++) memcpy(d->frame.y + (size_t)y * w, luma + (size_t)y * stride, w);
	for (uint32_t y = 0; y < h / 2; y++)
		for (uint32_t x = 0; x < w / 2; x++) {
			size_t row = (size_t)(top / 2 + y), column = (size_t)(left / 2 + x), o = (size_t)y * (w / 2) + x;
			if (planar) {
				d->frame.u[o] = chroma[row * (size_t)(stride / 2) + column];
				d->frame.v[o] = chroma[plane + row * (size_t)(stride / 2) + column];
			} else {
				d->frame.u[o] = chroma[row * (size_t)stride + column * 2];
				d->frame.v[o] = chroma[row * (size_t)stride + column * 2 + 1];
			}
		}
	return true;
}

static bool feed_sample(AMediaCodec *codec, AMediaExtractor *extractor) {
	ssize_t index = AMediaCodec_dequeueInputBuffer(codec, MP4_POLL_US);
	if (index < 0) return false;
	size_t capacity = 0;
	uint8_t *buffer = AMediaCodec_getInputBuffer(codec, (size_t)index, &capacity);
	ssize_t size = AMediaExtractor_readSampleData(extractor, buffer, capacity);
	if (size < 0) {
		AMediaCodec_queueInputBuffer(codec, (size_t)index, 0, 0, 0, AMEDIACODEC_BUFFER_FLAG_END_OF_STREAM);
		return true;
	}
	AMediaCodec_queueInputBuffer(codec, (size_t)index, 0, (size_t)size, (uint64_t)AMediaExtractor_getSampleTime(extractor), 0);
	AMediaExtractor_advance(extractor);
	return false;
}

static bool decode_nearest(AMediaCodec *codec, AMediaExtractor *extractor, int64_t target, struct decoded *best) {
	bool input_done = false, done = false, found = false;
	int64_t started = now_ms();
	while (!done && now_ms() - started < MP4_DECODE_MS) {
		if (!input_done) input_done = feed_sample(codec, extractor);
		AMediaCodecBufferInfo info;
		ssize_t index = AMediaCodec_dequeueOutputBuffer(codec, &info, MP4_POLL_US);
		if (index < 0) continue;
		if (info.size > 0 && (!found || llabs(info.presentationTimeUs - target) < llabs(best->us - target))) {
			size_t size = 0;
			uint8_t *data = AMediaCodec_getOutputBuffer(codec, (size_t)index, &size);
			AMediaFormat *format = AMediaCodec_getOutputFormat(codec);
			found = data && copy_decoded(best, format, data + info.offset, (size_t)info.size, info.presentationTimeUs);
			AMediaFormat_delete(format);
			if (!found) {
				AMediaCodec_releaseOutputBuffer(codec, (size_t)index, false);
				return false;
			}
		}
		done = (info.flags & AMEDIACODEC_BUFFER_FLAG_END_OF_STREAM) || (found && info.presentationTimeUs >= target);
		AMediaCodec_releaseOutputBuffer(codec, (size_t)index, false);
	}
	if (!found) fprintf(stderr, "no decoded frame within %d ms\n", MP4_DECODE_MS);
	return found;
}

static int mp4frame(int argc, char **argv) {
	if (argc != 2) return 2;
	int64_t target = atoll(argv[1]);
	struct media m;
	if (!start_binder_threads() || !media_open(&m, argv[0])) return 1;
	AMediaFormat *format = NULL;
	const char *mime = NULL;
	size_t tracks = AMediaExtractor_getTrackCount(m.extractor), track = 0;
	for (; track < tracks; track++) {
		format = AMediaExtractor_getTrackFormat(m.extractor, track);
		if (AMediaFormat_getString(format, AMEDIAFORMAT_KEY_MIME, &mime) && !strncmp(mime, "video/", 6)) break;
		AMediaFormat_delete(format);
		format = NULL;
	}
	if (!format) {
		fprintf(stderr, "%s: no video track\n", argv[0]);
		media_close(&m);
		return 1;
	}
	int32_t rotation = 0;
	AMediaFormat_getInt32(format, AMEDIAFORMAT_KEY_ROTATION, &rotation);
	AMediaFormat_setInt32(format, AMEDIAFORMAT_KEY_COLOR_FORMAT, COLOR_FORMAT_YUV420_PLANAR);
	AMediaCodec *codec = AMediaCodec_createDecoderByType(mime);
	media_status_t s = codec ? AMediaCodec_configure(codec, format, NULL, NULL, 0) : AMEDIA_ERROR_UNSUPPORTED;
	if (s == AMEDIA_OK) s = AMediaCodec_start(codec);
	struct decoded best = {};
	bool ok = s == AMEDIA_OK;
	if (!ok) fprintf(stderr, "%s decoder: %d\n", mime, s);
	if (ok) {
		AMediaExtractor_selectTrack(m.extractor, track);
		AMediaExtractor_seekTo(m.extractor, target, AMEDIAEXTRACTOR_SEEK_PREVIOUS_SYNC);
		ok = decode_nearest(codec, m.extractor, target, &best);
		AMediaCodec_stop(codec);
	}
	if (ok) {
		printf("MP4_FRAME %ux%u us=%lld rotation=%d\n", best.frame.width, best.frame.height, (long long)best.us, rotation);
		print_frame_upright("MP4_UPRIGHT", &best.frame, rotation);
	}
	free(best.frame.y);
	free(best.frame.u);
	free(best.frame.v);
	if (codec) AMediaCodec_delete(codec);
	AMediaFormat_delete(format);
	media_close(&m);
	return ok ? 0 : 1;
}

static const struct {
	const char *name;
	const char *args;
	int (*run)(int argc, char **argv);
} subcommands[] = {
	{"gralloc", "", gralloc},
	{"v4l2", " <NV12|I420|YUYV> <width> <height> <frames>", v4l2},
	{"list", "", list},
	{"capture",
	 " <id> <width>x<height> --frames <n> [--private] [--pause <ms>] [--reconfigure <width>x<height>]"
	 " [--jpeg <width>x<height> [--save <path>]]",
	 capture},
	{"eglself", "", eglself},
	{"cycle", " <rounds>", cycle},
	{"badconfig", "", badconfig},
	{"jpeginfo", " <file>", jpeginfo},
	{"mp4info", " <file>", mp4info},
	{"mp4frame", " <file> <us>", mp4frame},
};

int main(int argc, char **argv) {
	if (argc >= 2)
		for (size_t i = 0; i < sizeof subcommands / sizeof subcommands[0]; i++)
			if (!strcmp(argv[1], subcommands[i].name)) {
				int r = subcommands[i].run(argc - 2, argv + 2);
				if (r == 2) fprintf(stderr, "usage: camcheck %s%s\n", subcommands[i].name, subcommands[i].args);
				return r;
			}
	fprintf(stderr, "usage: camcheck <subcommand> [args]\nsubcommands:");
	for (size_t i = 0; i < sizeof subcommands / sizeof subcommands[0]; i++) fprintf(stderr, " %s", subcommands[i].name);
	fprintf(stderr, "\n");
	return 2;
}
