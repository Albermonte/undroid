// SPDX-License-Identifier: MIT

import { convertFrame } from "./convert.js";
import { coverRect, fieldCrop } from "./geometry.js";
import { drawPoster } from "./poster.js";
import { createFramePump } from "./pump.js";

const POSTER_W = 360;
const POSTER_H = 640;
const FIELD_ASPECT = 9 / 16;
const FOV_Y = (80 * Math.PI) / 180;
const DRIFT = 0.05;
const TILT = 0.1;
const DRIFT_PERIOD_MS = 4000;
const EYE = [0, 1.5, 0];
const LIGHT = [0, 3, -1.5];
const ROOM = { halfWidth: 1.5, height: 3.4, depth: 4.5 };
const FLOOR = [0.2, 0.62, 0.24];
const WALL = [0.86, 0.8, 0.7];
const CEILING = [0.94, 0.94, 0.92];
const FLOATS_PER_VERTEX = 11;
const NO_TEXTURE = -1;

const VERTEX_SHADER = `#version 300 es
in vec3 aPos;
in vec3 aNormal;
in vec3 aColor;
in vec2 aUv;
uniform mat4 uViewProj;
uniform vec2 uCrop;
out vec3 vPos;
out vec3 vNormal;
out vec3 vColor;
out vec2 vUv;
void main() {
	vec4 c = uViewProj * vec4(aPos, 1.0);
	gl_Position = vec4((c.w * (1.0 - 2.0 * uCrop.x) - c.y) / uCrop.y - c.w, -c.x, c.z, c.w);
	vPos = aPos;
	vNormal = aNormal;
	vColor = aColor;
	vUv = aUv;
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec3 vPos;
in vec3 vNormal;
in vec3 vColor;
in vec2 vUv;
uniform sampler2D uPoster;
uniform vec3 uLight;
out vec4 outColor;
void main() {
	vec3 base = vUv.x < 0.0 ? vColor : texture(uPoster, vUv).rgb;
	vec3 toLight = uLight - vPos;
	float dist = length(toLight);
	float diffuse = max(dot(normalize(vNormal), toLight / dist), 0.0) / (1.0 + 0.06 * dist * dist);
	outColor = vec4(base * min(0.4 + 1.1 * diffuse, 1.0), 1.0);
}`;

function multiplyInto(a, b, out) {
	for (let col = 0; col < 4; col++) {
		for (let row = 0; row < 4; row++) {
			let sum = 0;
			for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
			out[col * 4 + row] = sum;
		}
	}
	return out;
}

function perspective(fovY, aspect, near, far) {
	const f = 1 / Math.tan(fovY / 2);
	const range = near - far;
	return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / range, -1, 0, 0, (2 * far * near) / range, 0]);
}

function setRotationX(a, out) {
	const c = Math.cos(a);
	const s = Math.sin(a);
	out.fill(0);
	out[0] = 1;
	out[5] = c;
	out[6] = s;
	out[9] = -s;
	out[10] = c;
	out[15] = 1;
	return out;
}

function setRotationY(a, out) {
	const c = Math.cos(a);
	const s = Math.sin(a);
	out.fill(0);
	out[0] = c;
	out[2] = -s;
	out[5] = 1;
	out[8] = s;
	out[10] = c;
	out[15] = 1;
	return out;
}

function translation(x, y, z) {
	return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
}

function buildRoom() {
	const data = [];

	function vertex(p, n, color, uv) {
		data.push(...p, ...n, ...color, ...uv);
	}

	function quad(corners, normal, color, uvs) {
		for (const i of [0, 1, 2, 0, 2, 3]) vertex(corners[i], normal, color, uvs?.[i] ?? [NO_TEXTURE, 0]);
	}

	function box(cx, cy, cz, sx, sy, sz, color) {
		const [x0, x1, y0, y1, z0, z1] = [cx - sx / 2, cx + sx / 2, cy - sy / 2, cy + sy / 2, cz - sz / 2, cz + sz / 2];
		quad([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], color);
		quad([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], color);
		quad([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], color);
		quad([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], color);
		quad([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], color);
	}

	function sphere(cx, cy, cz, r, color) {
		const rings = 18;
		const slices = 28;
		const at = (i, j) => {
			const theta = (i / rings) * Math.PI;
			const phi = (j / slices) * 2 * Math.PI;
			const n = [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
			return { p: [cx + r * n[0], cy + r * n[1], cz + r * n[2]], n };
		};
		for (let i = 0; i < rings; i++) {
			for (let j = 0; j < slices; j++) {
				const [a, b, c, d] = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
				for (const v of [a, b, c, a, c, d]) vertex(v.p, v.n, color, [NO_TEXTURE, 0]);
			}
		}
	}

	function cylinder(cx, y0, cz, r, h, color) {
		const slices = 28;
		for (let j = 0; j < slices; j++) {
			const [a0, a1] = [(j / slices) * 2 * Math.PI, ((j + 1) / slices) * 2 * Math.PI];
			const [x0, z0, x1, z1] = [Math.cos(a0), Math.sin(a0), Math.cos(a1), Math.sin(a1)];
			const side = (x, z, y) => [cx + r * x, y, cz + r * z];
			const corners = [side(x0, z0, y0), side(x1, z1, y0), side(x1, z1, y0 + h), side(x0, z0, y0 + h)];
			const normals = [[x0, 0, z0], [x1, 0, z1], [x1, 0, z1], [x0, 0, z0]];
			for (const i of [0, 1, 2, 0, 2, 3]) vertex(corners[i], normals[i], color, [NO_TEXTURE, 0]);
			for (const p of [[cx, y0 + h, cz], [cx + r * x0, y0 + h, cz + r * z0], [cx + r * x1, y0 + h, cz + r * z1]].reverse()) vertex(p, [0, 1, 0], color, [NO_TEXTURE, 0]);
		}
	}

	const { halfWidth: hw, height: h, depth: d } = ROOM;
	quad([[-hw, 0, 1], [hw, 0, 1], [hw, 0, -d], [-hw, 0, -d]], [0, 1, 0], FLOOR);
	quad([[-hw, h, -d], [hw, h, -d], [hw, h, 1], [-hw, h, 1]], [0, -1, 0], CEILING);
	quad([[-hw, 0, -d], [hw, 0, -d], [hw, h, -d], [-hw, h, -d]], [0, 0, 1], WALL);
	quad([[-hw, 0, 1], [-hw, 0, -d], [-hw, h, -d], [-hw, h, 1]], [1, 0, 0], WALL);
	quad([[hw, 0, -d], [hw, 0, 1], [hw, h, 1], [hw, h, -d]], [-1, 0, 0], WALL);
	const [pw, ph, py] = [1.2, (1.2 * POSTER_H) / POSTER_W, 1.9];
	quad(
		[[-pw / 2, py - ph / 2, 0.01 - d], [pw / 2, py - ph / 2, 0.01 - d], [pw / 2, py + ph / 2, 0.01 - d], [-pw / 2, py + ph / 2, 0.01 - d]],
		[0, 0, 1],
		WALL,
		[[0, 1], [1, 1], [1, 0], [0, 0]],
	);
	box(-0.7, 0.3, -2.4, 0.6, 0.6, 0.6, [0.85, 0.15, 0.12]);
	sphere(0.65, 0.4, -2.1, 0.4, [0.15, 0.3, 0.85]);
	cylinder(0.05, 0, -3.3, 0.28, 0.9, [0.92, 0.78, 0.12]);
	return new Float32Array(data);
}

function compile(gl, type, source) {
	const shader = gl.createShader(type);
	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader failed");
	return shader;
}

function createRenderer(gl) {
	const program = gl.createProgram();
	gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
	gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
	gl.linkProgram(program);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link failed");
	gl.useProgram(program);

	const room = buildRoom();
	gl.bindVertexArray(gl.createVertexArray());
	gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
	gl.bufferData(gl.ARRAY_BUFFER, room, gl.STATIC_DRAW);
	const stride = FLOATS_PER_VERTEX * 4;
	for (const { name, size, offset } of [{ name: "aPos", size: 3, offset: 0 }, { name: "aNormal", size: 3, offset: 3 }, { name: "aColor", size: 3, offset: 6 }, { name: "aUv", size: 2, offset: 9 }]) {
		const location = gl.getAttribLocation(program, name);
		gl.enableVertexAttribArray(location);
		gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset * 4);
	}

	const texture = gl.createTexture();
	gl.bindTexture(gl.TEXTURE_2D, texture);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

	const viewProj = gl.getUniformLocation(program, "uViewProj");
	const crop = gl.getUniformLocation(program, "uCrop");
	gl.uniform1i(gl.getUniformLocation(program, "uPoster"), 0);
	gl.uniform3f(gl.getUniformLocation(program, "uLight"), ...LIGHT);
	gl.enable(gl.DEPTH_TEST);
	gl.clearColor(0, 0, 0, 1);

	return {
		uploadPoster(source) {
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
			gl.generateMipmap(gl.TEXTURE_2D);
		},
		draw(width, height, matrix, field) {
			gl.viewport(0, 0, width, height);
			gl.uniformMatrix4fv(viewProj, false, matrix);
			gl.uniform2f(crop, field.x, field.w);
			gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
			gl.drawArrays(gl.TRIANGLES, 0, room.length / FLOATS_PER_VERTEX);
		},
	};
}

export function createSceneSource({ createCanvas, now = () => performance.now() }) {
	const projection = perspective(FOV_Y, FIELD_ASPECT, 0.1, 20);
	const eyeTranslation = translation(-EYE[0], -EYE[1], -EYE[2]);
	const rotX = new Float32Array(16);
	const rotY = new Float32Array(16);
	const rotXY = new Float32Array(16);
	const view = new Float32Array(16);
	const viewProj = new Float32Array(16);
	let canvas = null;
	let posterCanvas = null;
	let posterStale = true;
	let bitmap = null;
	let gl = null;
	let renderer = null;
	let pixels = null;
	let cropW = 0;
	let cropH = 0;
	let crop = null;

	function paintPoster() {
		posterCanvas ??= createCanvas(POSTER_W, POSTER_H);
		const ctx = posterCanvas.getContext("2d");
		if (bitmap) {
			const { sx, sy, sw, sh } = coverRect(bitmap.width, bitmap.height, POSTER_W, POSTER_H);
			ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, POSTER_W, POSTER_H);
		} else {
			drawPoster(ctx, POSTER_W, POSTER_H);
		}
	}

	function render(width, height) {
		canvas ??= createCanvas(width, height);
		if (canvas.width !== width) canvas.width = width;
		if (canvas.height !== height) canvas.height = height;
		if (!renderer) {
			gl = canvas.getContext("webgl2", { antialias: false });
			if (!gl) return null;
			renderer = createRenderer(gl);
		}
		if (posterStale) {
			paintPoster();
			renderer.uploadPoster(posterCanvas);
			posterStale = false;
		}
		if (width !== cropW || height !== cropH) {
			cropW = width;
			cropH = height;
			crop = fieldCrop(width, height);
		}
		const drift = DRIFT * Math.sin(now() / DRIFT_PERIOD_MS);
		multiplyInto(setRotationX(TILT - drift, rotX), setRotationY(-drift, rotY), rotXY);
		multiplyInto(rotXY, eyeTranslation, view);
		multiplyInto(projection, view, viewProj);
		renderer.draw(width, height, viewProj, crop);
		if (pixels?.length !== width * height * 4) pixels = new Uint8Array(width * height * 4);
		gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
		return pixels;
	}

	const pump = createFramePump({
		render,
		convert: convertFrame,
		setInterval: (fn, ms) => setInterval(fn, ms),
		clearInterval: (id) => clearInterval(id),
	});

	return {
		kind: "scene",
		onState: null,
		start: pump.start,
		stop: pump.stop,
		read: pump.read,
		state: () => "ready",
		setPoster(next) {
			bitmap = next;
			posterStale = true;
		},
	};
}
