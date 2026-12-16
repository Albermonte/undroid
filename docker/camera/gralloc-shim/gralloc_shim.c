// SPDX-License-Identifier: MIT
#define _GNU_SOURCE
#include <android/log.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <hardware/gralloc.h>
#include <limits.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/system_properties.h>
#include <unistd.h>

#define LOG_TAG "gralloc-shim"
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)
#define GRALLOC_MODULE_PERFORM_GET_DRM_FD 0x40000002
#define USAGE_SW (GRALLOC_USAGE_SW_READ_MASK | GRALLOC_USAGE_SW_WRITE_MASK)
#define USAGE_CPU (USAGE_SW | GRALLOC_USAGE_HW_CAMERA_MASK | GRALLOC_USAGE_HW_VIDEO_ENCODER)
#define PLANES 3

static const gralloc_module_t *real;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;

struct gbm_device;
struct gbm_bo;
struct gbm_import_fd_data {
	int fd;
	uint32_t width, height, stride, format;
};
#define GBM_FORMAT_R8 0x20203852
#define GBM_BO_USE_RENDERING (1 << 2)
#define GBM_BO_USE_LINEAR (1 << 4)
#define GBM_BO_IMPORT_FD 0x5503
#define GBM_BO_TRANSFER_READ (1 << 0)
#define GBM_BO_TRANSFER_WRITE (1 << 1)

static struct {
	struct gbm_device *(*create_device)(int fd);
	struct gbm_bo *(*bo_create)(struct gbm_device *, uint32_t w, uint32_t h, uint32_t format, uint32_t flags);
	struct gbm_bo *(*bo_import)(struct gbm_device *, uint32_t type, void *buffer, uint32_t flags);
	int (*bo_get_fd)(struct gbm_bo *);
	uint32_t (*bo_get_stride)(struct gbm_bo *);
	void *(*bo_map)(struct gbm_bo *, uint32_t x, uint32_t y, uint32_t w, uint32_t h, uint32_t flags,
	                uint32_t *stride, void **map_data);
	void (*bo_unmap)(struct gbm_bo *, void *map_data);
	void (*bo_destroy)(struct gbm_bo *);
	struct gbm_device *dev;
} gbm;

static void gbm_init(void) {
	void *so = dlopen("libgbm.so.1", RTLD_NOW | RTLD_LOCAL);
	if (!so) {
		LOGE("libgbm.so.1: %s", dlerror());
		return;
	}
	gbm.create_device = dlsym(so, "gbm_create_device");
	gbm.bo_create = dlsym(so, "gbm_bo_create");
	gbm.bo_import = dlsym(so, "gbm_bo_import");
	gbm.bo_get_fd = dlsym(so, "gbm_bo_get_fd");
	gbm.bo_get_stride = dlsym(so, "gbm_bo_get_stride");
	gbm.bo_map = dlsym(so, "gbm_bo_map");
	gbm.bo_unmap = dlsym(so, "gbm_bo_unmap");
	gbm.bo_destroy = dlsym(so, "gbm_bo_destroy");
	if (!gbm.create_device || !gbm.bo_create || !gbm.bo_import || !gbm.bo_get_fd || !gbm.bo_get_stride ||
	    !gbm.bo_map || !gbm.bo_unmap || !gbm.bo_destroy) {
		LOGE("libgbm.so.1 lacks a gbm_ function");
		return;
	}
	char path[PROP_VALUE_MAX] = "";
	if (__system_property_get("gralloc.gbm.device", path) <= 0) strcpy(path, "/dev/dri/renderD128");
	int fd = open(path, O_RDWR | O_CLOEXEC);
	if (fd < 0) {
		LOGE("%s: %s", path, strerror(errno));
		return;
	}
	gbm.dev = gbm.create_device(fd);
	if (!gbm.dev) {
		LOGE("gbm_create_device(%s) failed", path);
		close(fd);
	}
}

static bool gbm_ready(void) {
	static pthread_once_t once = PTHREAD_ONCE_INIT;
	pthread_once(&once, gbm_init);
	return gbm.dev;
}

static native_handle_t *handle_create(int fds, int ints) {
	native_handle_t *h = malloc(sizeof(native_handle_t) + sizeof(int) * (size_t)(fds + ints));
	if (!h) return NULL;
	h->version = sizeof(native_handle_t);
	h->numFds = fds;
	h->numInts = ints;
	for (int i = 0; i < fds; i++) h->data[i] = -1;
	return h;
}

static void handle_close_delete(buffer_handle_t handle) {
	native_handle_t *h = (native_handle_t *)handle;
	for (int i = 0; i < h->numFds; i++)
		if (h->data[i] >= 0) close(h->data[i]);
	free(h);
}

static bool is_yuv420(int format) {
	return format == HAL_PIXEL_FORMAT_YCbCr_420_888 || format == HAL_PIXEL_FORMAT_YV12;
}

static bool cr_first(int format) { return format == HAL_PIXEL_FORMAT_YV12; }

static size_t align16(size_t n) { return (n + 15) & ~(size_t)15; }

struct yv12_layout {
	size_t ystride, cstride, offsets[PLANES], size;
};

// The YV12 layout from graphics/common PixelFormat.aidl: Y, then Cr, then Cb,
// with the chroma stride half the luma stride, 16-aligned.
static struct yv12_layout yv12_layout(size_t ystride, int height) {
	struct yv12_layout l = {.ystride = ystride, .cstride = align16(ystride / 2)};
	size_t ysize = ystride * (size_t)height, csize = l.cstride * (size_t)((height + 1) / 2);
	l.offsets[0] = 0;
	l.offsets[1] = ysize;
	l.offsets[2] = ysize + csize;
	l.size = ysize + 2 * csize;
	return l;
}

#define PLANAR_MAGIC 0x756e6479
#define MEM_MAGIC 0x756e646d

struct planar_handle {
	native_handle_t base;
	int fds[PLANES];
	int magic, width, height, format, usage;
	int widths[PLANES], heights[PLANES], strides[PLANES];
};
#define PLANAR_INTS ((int)((sizeof(struct planar_handle) - sizeof(native_handle_t)) / sizeof(int)) - PLANES)

struct mem_handle {
	native_handle_t base;
	int fd;
	int magic, width, height, format, usage, size;
};
#define MEM_INTS ((int)((sizeof(struct mem_handle) - sizeof(native_handle_t)) / sizeof(int)) - 1)

#define MAX_DIMENSION 16384

static int plane_width(int width, int plane) { return plane ? (width + 1) / 2 : width; }
static int plane_height(int height, int plane) { return plane ? (height + 1) / 2 : height; }

static bool planes_consistent(const struct planar_handle *h) {
	if (h->width <= 0 || h->height <= 0 || h->width > MAX_DIMENSION || h->height > MAX_DIMENSION) return false;
	for (int i = 0; i < PLANES; i++)
		if (h->widths[i] != plane_width(h->width, i) || h->heights[i] != plane_height(h->height, i) ||
		    h->strides[i] < h->widths[i] || h->strides[i] > 4 * MAX_DIMENSION)
			return false;
	return true;
}

static const struct planar_handle *as_planar(buffer_handle_t handle) {
	const struct planar_handle *h = (const struct planar_handle *)handle;
	if (!h || h->base.numFds != PLANES || h->base.numInts != PLANAR_INTS || h->magic != PLANAR_MAGIC) return NULL;
	return planes_consistent(h) ? h : NULL;
}

static const struct mem_handle *as_mem(buffer_handle_t handle) {
	const struct mem_handle *h = (const struct mem_handle *)handle;
	if (!h || h->base.numFds != 1 || h->base.numInts != MEM_INTS || h->magic != MEM_MAGIC) return NULL;
	return h;
}

static bool ours(buffer_handle_t handle) { return as_planar(handle) || as_mem(handle); }

struct mapping {
	buffer_handle_t handle;
	int locks;
	struct gbm_bo *bo[PLANES];
	uint8_t *addr[PLANES];
	void *map_data[PLANES];
	uint32_t stride[PLANES];
	bool mapped_write;
	uint8_t *contiguous;
	void *mem;
	size_t mem_size;
	struct mapping *next;
};
static struct mapping *mappings;

static struct mapping **find(buffer_handle_t handle) {
	struct mapping **m = &mappings;
	while (*m && (*m)->handle != handle) m = &(*m)->next;
	return m;
}

static struct mapping *find_or_add(buffer_handle_t handle) {
	struct mapping **slot = find(handle);
	if (!*slot && (*slot = calloc(1, sizeof **slot))) (*slot)->handle = handle;
	return *slot;
}

static size_t yv12_stride(int width) { return align16((size_t)width); }

static void copy_planes(const struct planar_handle *p, const struct mapping *m, bool to_planes) {
	struct yv12_layout l = yv12_layout(yv12_stride(p->width), p->height);
	for (int i = 0; i < PLANES; i++) {
		size_t flat_stride = i ? l.cstride : l.ystride;
		for (int row = 0; row < p->heights[i]; row++) {
			uint8_t *plane = m->addr[i] + (size_t)row * m->stride[i];
			uint8_t *flat = m->contiguous + l.offsets[i] + (size_t)row * flat_stride;
			memcpy(to_planes ? plane : flat, to_planes ? flat : plane, (size_t)p->widths[i]);
		}
	}
}

static void release_planes(const struct planar_handle *p, struct mapping *m) {
	if (m->contiguous) {
		if (m->mapped_write) copy_planes(p, m, true);
		free(m->contiguous);
		m->contiguous = NULL;
	}
	for (int i = 0; i < PLANES; i++) {
		if (m->addr[i]) gbm.bo_unmap(m->bo[i], m->map_data[i]);
		m->addr[i] = NULL;
		m->map_data[i] = NULL;
	}
	m->mapped_write = false;
}

static void forget(buffer_handle_t handle) {
	const struct planar_handle *p = as_planar(handle);
	pthread_mutex_lock(&lock);
	struct mapping **slot = find(handle), *m = *slot;
	if (m) {
		*slot = m->next;
		if (p) release_planes(p, m);
		for (int i = 0; i < PLANES; i++)
			if (m->bo[i]) gbm.bo_destroy(m->bo[i]);
		if (m->mem) munmap(m->mem, m->mem_size);
		free(m);
	}
	pthread_mutex_unlock(&lock);
}

static int alloc_planar(int w, int h, int format, int usage, buffer_handle_t *out, int *stride) {
	if (w <= 0 || h <= 0 || w > MAX_DIMENSION || h > MAX_DIMENSION) return -EINVAL;
	if (!gbm_ready()) return -ENODEV;
	native_handle_t *nh = handle_create(PLANES, PLANAR_INTS);
	if (!nh) return -ENOMEM;
	struct planar_handle *p = (struct planar_handle *)nh;
	*p = (struct planar_handle){.base = *nh, .magic = PLANAR_MAGIC, .width = w, .height = h, .format = format, .usage = usage};
	for (int i = 0; i < PLANES; i++) p->fds[i] = -1;
	for (int i = 0; i < PLANES; i++) {
		p->widths[i] = plane_width(w, i);
		p->heights[i] = plane_height(h, i);
		struct gbm_bo *bo = gbm.bo_create(gbm.dev, (uint32_t)p->widths[i], (uint32_t)p->heights[i], GBM_FORMAT_R8,
		                                  GBM_BO_USE_RENDERING | GBM_BO_USE_LINEAR);
		if (!bo) {
			LOGE("gbm_bo_create %dx%d R8 failed", p->widths[i], p->heights[i]);
			handle_close_delete(nh);
			return -ENOMEM;
		}
		p->strides[i] = (int)gbm.bo_get_stride(bo);
		p->fds[i] = gbm.bo_get_fd(bo);
		gbm.bo_destroy(bo);
		if (p->fds[i] < 0) {
			handle_close_delete(nh);
			return -EINVAL;
		}
	}
	*out = nh;
	*stride = cr_first(format) ? (int)yv12_stride(w) : 0;
	return 0;
}

static size_t mem_bytes(int format, int w, int h) {
	if (w <= 0 || h <= 0) return 0;
	return is_yuv420(format) ? yv12_layout(yv12_stride(w), h).size : (size_t)w * (size_t)h;
}

static int alloc_mem(int w, int h, int format, int usage, buffer_handle_t *out, int *stride) {
	size_t size = mem_bytes(format, w, h);
	if (!size || size > INT_MAX) return -EINVAL;
	int fd = memfd_create("gralloc", MFD_CLOEXEC | MFD_ALLOW_SEALING);
	if (fd < 0) return -errno;
	if (ftruncate(fd, (off_t)size) < 0 || fcntl(fd, F_ADD_SEALS, F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_SEAL) < 0) {
		int r = -errno;
		close(fd);
		return r;
	}
	native_handle_t *nh = handle_create(1, MEM_INTS);
	if (!nh) {
		close(fd);
		return -ENOMEM;
	}
	struct mem_handle *m = (struct mem_handle *)nh;
	*m = (struct mem_handle){.base = *nh, .fd = fd, .magic = MEM_MAGIC, .width = w, .height = h, .format = format,
	                         .usage = usage, .size = (int)size};
	*out = nh;
	*stride = format == HAL_PIXEL_FORMAT_YCbCr_420_888 ? 0 : cr_first(format) ? (int)yv12_stride(w) : w;
	return 0;
}

static bool import_planes(const struct planar_handle *p, struct mapping *m) {
	for (int i = 0; i < PLANES; i++) {
		if (m->bo[i]) continue;
		off_t size = lseek(p->fds[i], 0, SEEK_END);
		if (size < 0 || (size_t)size < (size_t)p->strides[i] * (size_t)p->heights[i]) {
			LOGE("plane %d: %lld bytes, smaller than its stride and height", i, (long long)size);
			return false;
		}
		struct gbm_import_fd_data data = {
			.fd = p->fds[i],
			.width = (uint32_t)p->widths[i],
			.height = (uint32_t)p->heights[i],
			.stride = (uint32_t)p->strides[i],
			.format = GBM_FORMAT_R8,
		};
		m->bo[i] = gbm.bo_import(gbm.dev, GBM_BO_IMPORT_FD, &data, GBM_BO_USE_RENDERING | GBM_BO_USE_LINEAR);
		if (!m->bo[i]) {
			LOGE("gbm_bo_import of plane %d failed", i);
			return false;
		}
	}
	return true;
}

static bool map_planes(const struct planar_handle *p, struct mapping *m, bool write) {
	if (!gbm_ready() || !import_planes(p, m)) return false;
	uint32_t flags = GBM_BO_TRANSFER_READ | (write ? GBM_BO_TRANSFER_WRITE : 0);
	for (int i = 0; i < PLANES; i++) {
		m->addr[i] = gbm.bo_map(m->bo[i], 0, 0, (uint32_t)p->widths[i], (uint32_t)p->heights[i], flags,
		                        &m->stride[i], &m->map_data[i]);
		if (!m->addr[i]) {
			LOGE("gbm_bo_map of plane %d failed", i);
			return false;
		}
	}
	m->mapped_write = write;
	return true;
}

static int lock_planes(const struct planar_handle *p, int usage, struct mapping **out) {
	struct mapping *m = find_or_add(&p->base);
	if (!m) return -ENOMEM;
	bool write = usage & GRALLOC_USAGE_SW_WRITE_MASK;
	if (m->addr[0] && (write || m->mapped_write)) return -EBUSY;
	if (!m->addr[0] && !map_planes(p, m, write)) {
		release_planes(p, m);
		return -EINVAL;
	}
	m->locks++;
	*out = m;
	return 0;
}

#define PROBE_SLOTS 8

static thread_local struct {
	buffer_handle_t handle;
	int count;
} probes[PROBE_SLOTS];

static bool begin_probe(buffer_handle_t handle) {
	for (int i = 0; i < PROBE_SLOTS; i++)
		if (probes[i].count && probes[i].handle == handle) return ++probes[i].count;
	for (int i = 0; i < PROBE_SLOTS; i++)
		if (!probes[i].count) {
			probes[i].handle = handle;
			probes[i].count = 1;
			return true;
		}
	return false;
}

static bool end_probe(buffer_handle_t handle) {
	for (int i = 0; i < PROBE_SLOTS; i++)
		if (probes[i].count && probes[i].handle == handle) {
			probes[i].count--;
			return true;
		}
	return false;
}

static void set_chroma(struct android_ycbcr *ycbcr, int format, void *first, void *second) {
	ycbcr->cr = cr_first(format) ? first : second;
	ycbcr->cb = cr_first(format) ? second : first;
}

// Mesa's u_gralloc_fallback calls lock_ycbcr without CPU usage, reads the
// pointers as offsets into one dma-buf, and unlocks on the same thread right
// after. Each plane here has its own fd, and virgl ignores plane offsets on
// non-blob resources, so the offsets only set Mesa's chroma order: it compares
// cr with cb and accepts YV12 only as Cr first, hence Cb at 1.
static int probe_planar_ycbcr(const struct planar_handle *p, struct android_ycbcr *ycbcr) {
	if (!begin_probe(&p->base)) return -ENOMEM;
	if (cr_first(p->format)) ycbcr->cb = (void *)1;
	ycbcr->ystride = (size_t)p->strides[0];
	ycbcr->cstride = (size_t)p->strides[1];
	return 0;
}

static int lock_planar_ycbcr(const struct planar_handle *p, int usage, struct android_ycbcr *ycbcr) {
	memset(ycbcr, 0, sizeof *ycbcr);
	ycbcr->chroma_step = 1;
	if (!(usage & USAGE_SW)) return probe_planar_ycbcr(p, ycbcr);
	pthread_mutex_lock(&lock);
	struct mapping *m = NULL;
	int r = lock_planes(p, usage, &m);
	if (!r) {
		ycbcr->y = m->addr[0];
		set_chroma(ycbcr, p->format, m->addr[1], m->addr[2]);
		ycbcr->ystride = m->stride[0];
		ycbcr->cstride = m->stride[1];
	}
	pthread_mutex_unlock(&lock);
	return r;
}

static int lock_planar_contiguous(const struct planar_handle *p, int usage, void **vaddr) {
	if (!cr_first(p->format) || !(usage & USAGE_SW)) return -EINVAL;
	pthread_mutex_lock(&lock);
	struct mapping *m = NULL;
	int r = lock_planes(p, usage, &m);
	if (!r && !m->contiguous && (m->contiguous = malloc(yv12_layout(yv12_stride(p->width), p->height).size)))
		copy_planes(p, m, false);
	if (!r && !m->contiguous) {
		if (!--m->locks) release_planes(p, m);
		r = -ENOMEM;
	}
	if (!r) *vaddr = m->contiguous;
	pthread_mutex_unlock(&lock);
	return r;
}

static void unlock_planar(const struct planar_handle *p) {
	if (end_probe(&p->base)) return;
	pthread_mutex_lock(&lock);
	struct mapping *m = *find(&p->base);
	if (m && m->locks && !--m->locks) release_planes(p, m);
	pthread_mutex_unlock(&lock);
}

static int lock_mem(const struct mem_handle *h, void **addr) {
	pthread_mutex_lock(&lock);
	struct mapping *m = *find(&h->base);
	if (!m) {
		struct stat st;
		int seals = fcntl(h->fd, F_GET_SEALS);
		void *mem = MAP_FAILED;
		size_t need = mem_bytes(h->format, h->width, h->height);
		if (need && need <= (size_t)h->size && seals >= 0 && seals & F_SEAL_SHRINK && !fstat(h->fd, &st) &&
		    st.st_size >= h->size)
			mem = mmap(NULL, (size_t)h->size, PROT_READ | PROT_WRITE, MAP_SHARED, h->fd, 0);
		if (mem == MAP_FAILED) LOGE("buffer fd is not a sealed memfd of %d bytes", h->size);
		else if (!(m = find_or_add(&h->base))) munmap(mem, (size_t)h->size);
		else {
			m->mem = mem;
			m->mem_size = (size_t)h->size;
		}
	}
	if (m) *addr = m->mem;
	pthread_mutex_unlock(&lock);
	return m ? 0 : -EINVAL;
}

static int lock_mem_ycbcr(const struct mem_handle *h, struct android_ycbcr *ycbcr) {
	if (!is_yuv420(h->format)) return -EINVAL;
	uint8_t *base;
	int r = lock_mem(h, (void **)&base);
	if (r) return r;
	struct yv12_layout l = yv12_layout(yv12_stride(h->width), h->height);
	memset(ycbcr, 0, sizeof *ycbcr);
	ycbcr->y = base;
	set_chroma(ycbcr, h->format, base + l.offsets[1], base + l.offsets[2]);
	ycbcr->ystride = l.ystride;
	ycbcr->cstride = l.cstride;
	ycbcr->chroma_step = 1;
	return 0;
}

struct shim_alloc_device {
	alloc_device_t base;
	alloc_device_t *real_dev;
};

static alloc_device_t *real_device(alloc_device_t *dev) {
	return ((struct shim_alloc_device *)dev)->real_dev;
}

// virgl drops the plane offsets of a single-fd YUV import, and orders CPU
// writes in one process against CPU reads in another only by chance.
static int shim_alloc(alloc_device_t *dev, int w, int h, int format, int usage, buffer_handle_t *handle, int *stride) {
	bool cpu_only = !(usage & ~USAGE_CPU);
	if (cpu_only && (format == HAL_PIXEL_FORMAT_BLOB || is_yuv420(format)))
		return alloc_mem(w, h, format, usage, handle, stride);
	if (is_yuv420(format)) return alloc_planar(w, h, format, usage, handle, stride);
	alloc_device_t *real_dev = real_device(dev);
	return real_dev->alloc(real_dev, w, h, format, usage, handle, stride);
}

static int shim_free(alloc_device_t *dev, buffer_handle_t handle) {
	if (ours(handle)) {
		forget(handle);
		handle_close_delete(handle);
		return 0;
	}
	alloc_device_t *real_dev = real_device(dev);
	return real_dev->free(real_dev, handle);
}

static void shim_dump(alloc_device_t *dev, char *buff, int buff_len) {
	alloc_device_t *real_dev = real_device(dev);
	real_dev->dump(real_dev, buff, buff_len);
}

static int shim_close(hw_device_t *dev) {
	alloc_device_t *real_dev = real_device((alloc_device_t *)dev);
	free(dev);
	return real_dev->common.close(&real_dev->common);
}

static int shim_open(const hw_module_t *module, const char *id, hw_device_t **device) {
	if (!real) return -ENODEV;
	int r = real->common.methods->open(&real->common, id, device);
	if (r || strcmp(id, GRALLOC_HARDWARE_GPU0)) return r;
	struct shim_alloc_device *shim = calloc(1, sizeof *shim);
	if (!shim) {
		(*device)->close(*device);
		*device = NULL;
		return -ENOMEM;
	}
	shim->real_dev = (alloc_device_t *)*device;
	shim->base = *shim->real_dev;
	shim->base.common.module = (hw_module_t *)module;
	shim->base.common.close = shim_close;
	shim->base.alloc = shim_alloc;
	shim->base.free = shim_free;
	shim->base.dump = shim->real_dev->dump ? shim_dump : NULL;
	*device = &shim->base.common;
	return 0;
}

static int shim_register_buffer(const gralloc_module_t *, buffer_handle_t handle) {
	if (ours(handle)) return 0;
	return real->registerBuffer(real, handle);
}

static int shim_unregister_buffer(const gralloc_module_t *, buffer_handle_t handle) {
	if (ours(handle)) {
		forget(handle);
		return 0;
	}
	return real->unregisterBuffer(real, handle);
}

static int shim_lock(const gralloc_module_t *, buffer_handle_t handle, int usage, int l, int t, int w, int h,
                     void **vaddr) {
	const struct mem_handle *mem = as_mem(handle);
	if (mem && mem->format == HAL_PIXEL_FORMAT_YCbCr_420_888) return -EINVAL;
	if (mem) return lock_mem(mem, vaddr);
	const struct planar_handle *planar = as_planar(handle);
	if (planar) return lock_planar_contiguous(planar, usage, vaddr);
	return real->lock(real, handle, usage, l, t, w, h, vaddr);
}

static int shim_unlock(const gralloc_module_t *, buffer_handle_t handle) {
	const struct planar_handle *planar = as_planar(handle);
	if (planar) {
		unlock_planar(planar);
		return 0;
	}
	if (as_mem(handle)) return 0;
	return real->unlock(real, handle);
}

static int shim_perform(const gralloc_module_t *, int operation, ...) {
	if (operation != GRALLOC_MODULE_PERFORM_GET_DRM_FD) return real->perform(real, operation);
	va_list args;
	va_start(args, operation);
	int *fd = va_arg(args, int *);
	va_end(args);
	return real->perform(real, operation, fd);
}

static int shim_lock_ycbcr(const gralloc_module_t *, buffer_handle_t handle, int usage, int l, int t, int w, int h,
                           struct android_ycbcr *ycbcr) {
	const struct planar_handle *planar = as_planar(handle);
	if (planar) return lock_planar_ycbcr(planar, usage, ycbcr);
	const struct mem_handle *mem = as_mem(handle);
	if (mem) return lock_mem_ycbcr(mem, ycbcr);
	return real->lock_ycbcr(real, handle, usage, l, t, w, h, ycbcr);
}

static hw_module_methods_t shim_methods = {.open = shim_open};

__attribute__((visibility("default"))) gralloc_module_t HMI = {
	.common = {
		.tag = HARDWARE_MODULE_TAG,
		.id = GRALLOC_HARDWARE_MODULE_ID,
		.name = "undroid gralloc shim",
		.author = "undroid",
		.methods = &shim_methods,
	},
};

static bool real_path(char *out, size_t size, const char *self) {
	size_t len = strlen(self);
	if (len < strlen(".so") || strcmp(self + len - strlen(".so"), ".so")) return false;
	int stem = (int)(len - strlen(".so"));
	return snprintf(out, size, "%.*s_real.so", stem, self) < (int)size;
}

static const gralloc_module_t *load_real(void) {
	Dl_info self;
	char path[PATH_MAX];
	if (!dladdr(&HMI, &self) || !self.dli_fname) {
		LOGE("dladdr found no path for HMI");
		return NULL;
	}
	if (!real_path(path, sizeof path, self.dli_fname)) {
		LOGE("%s: not a .so path", self.dli_fname);
		return NULL;
	}
	void *so = dlopen(path, RTLD_NOW | RTLD_LOCAL);
	const gralloc_module_t *module = so ? dlsym(so, HAL_MODULE_INFO_SYM_AS_STR) : NULL;
	if (!module) LOGE("%s: %s", path, dlerror());
	return module;
}

__attribute__((constructor)) static void wrap_real(void) {
	real = load_real();
	if (!real) return;
	HMI.common.module_api_version = real->common.module_api_version;
	HMI.common.hal_api_version = real->common.hal_api_version;
	HMI.registerBuffer = shim_register_buffer;
	HMI.unregisterBuffer = shim_unregister_buffer;
	HMI.lock = shim_lock;
	HMI.unlock = shim_unlock;
	HMI.perform = real->perform ? shim_perform : NULL;
	HMI.lock_ycbcr = shim_lock_ycbcr;
}
