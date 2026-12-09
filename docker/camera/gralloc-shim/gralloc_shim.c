// SPDX-License-Identifier: MIT
#include <android/log.h>
#include <dlfcn.h>
#include <errno.h>
#include <hardware/gralloc.h>
#include <limits.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define LOG_TAG "gralloc-shim"
#define GRALLOC_MODULE_PERFORM_GET_DRM_FD 0x40000002

static const gralloc_module_t *real;

static int real_format(int format) {
	return format == HAL_PIXEL_FORMAT_YCbCr_420_888 ? HAL_PIXEL_FORMAT_YCrCb_420_SP : format;
}

struct shim_alloc_device {
	alloc_device_t base;
	alloc_device_t *real_dev;
};

static alloc_device_t *real_device(alloc_device_t *dev) {
	return ((struct shim_alloc_device *)dev)->real_dev;
}

static int shim_alloc(alloc_device_t *dev, int w, int h, int format, int usage, buffer_handle_t *handle, int *stride) {
	alloc_device_t *real_dev = real_device(dev);
	return real_dev->alloc(real_dev, w, h, real_format(format), usage, handle, stride);
}

static int shim_free(alloc_device_t *dev, buffer_handle_t handle) {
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
	return real->registerBuffer(real, handle);
}

static int shim_unregister_buffer(const gralloc_module_t *, buffer_handle_t handle) {
	return real->unregisterBuffer(real, handle);
}

static int shim_lock(const gralloc_module_t *, buffer_handle_t handle, int usage, int l, int t, int w, int h,
                     void **vaddr) {
	return real->lock(real, handle, usage, l, t, w, h, vaddr);
}

static int shim_unlock(const gralloc_module_t *, buffer_handle_t handle) {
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
	return real->lock_ycbcr(real, handle, usage, l, t, w, h, ycbcr);
}

static int shim_lock_async(const gralloc_module_t *, buffer_handle_t handle, int usage, int l, int t, int w, int h,
                           void **vaddr, int fence_fd) {
	return real->lockAsync(real, handle, usage, l, t, w, h, vaddr, fence_fd);
}

static int shim_unlock_async(const gralloc_module_t *, buffer_handle_t handle, int *fence_fd) {
	return real->unlockAsync(real, handle, fence_fd);
}

static int shim_lock_async_ycbcr(const gralloc_module_t *, buffer_handle_t handle, int usage, int l, int t, int w,
                                 int h, struct android_ycbcr *ycbcr, int fence_fd) {
	return real->lockAsync_ycbcr(real, handle, usage, l, t, w, h, ycbcr, fence_fd);
}

static int32_t shim_get_transport_size(const gralloc_module_t *, buffer_handle_t handle, uint32_t *num_fds,
                                       uint32_t *num_ints) {
	return real->getTransportSize(real, handle, num_fds, num_ints);
}

static int32_t shim_validate_buffer_size(const gralloc_module_t *, buffer_handle_t handle, uint32_t w, uint32_t h,
                                         int32_t format, int usage, uint32_t stride) {
	return real->validateBufferSize(real, handle, w, h, real_format(format), usage, stride);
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
		__android_log_print(ANDROID_LOG_ERROR, LOG_TAG, "dladdr found no path for HMI");
		return NULL;
	}
	if (!real_path(path, sizeof path, self.dli_fname)) {
		__android_log_print(ANDROID_LOG_ERROR, LOG_TAG, "%s: not a .so path", self.dli_fname);
		return NULL;
	}
	void *so = dlopen(path, RTLD_NOW | RTLD_LOCAL);
	const gralloc_module_t *module = so ? dlsym(so, HAL_MODULE_INFO_SYM_AS_STR) : NULL;
	if (!module) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, "%s: %s", path, dlerror());
	return module;
}

__attribute__((constructor)) static void wrap_real(void) {
	real = load_real();
	if (!real) return;
	HMI.common.module_api_version = real->common.module_api_version;
	HMI.common.hal_api_version = real->common.hal_api_version;
	HMI.common.name = real->common.name;
	HMI.common.author = real->common.author;
	HMI.registerBuffer = real->registerBuffer ? shim_register_buffer : NULL;
	HMI.unregisterBuffer = real->unregisterBuffer ? shim_unregister_buffer : NULL;
	HMI.lock = real->lock ? shim_lock : NULL;
	HMI.unlock = real->unlock ? shim_unlock : NULL;
	HMI.perform = real->perform ? shim_perform : NULL;
	HMI.lock_ycbcr = real->lock_ycbcr ? shim_lock_ycbcr : NULL;
	HMI.lockAsync = real->lockAsync ? shim_lock_async : NULL;
	HMI.unlockAsync = real->unlockAsync ? shim_unlock_async : NULL;
	HMI.lockAsync_ycbcr = real->lockAsync_ycbcr ? shim_lock_async_ycbcr : NULL;
	HMI.getTransportSize = real->getTransportSize ? shim_get_transport_size : NULL;
	HMI.validateBufferSize = real->validateBufferSize ? shim_validate_buffer_size : NULL;
}
