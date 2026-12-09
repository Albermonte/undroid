// SPDX-License-Identifier: MIT

import { rgbaToI420, rgbaToNv12, rgbaToYuyv } from "../sdk/web.mjs";

const CONVERTERS = { NV12: rgbaToNv12, I420: rgbaToI420, YUYV: rgbaToYuyv };

export function convertFrame(rgba, format, out) {
	CONVERTERS[format.pixelFormat](rgba, format.width, format.height, out);
}
