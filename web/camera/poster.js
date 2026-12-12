// SPDX-License-Identifier: MIT

export const QR_MATRIX = [
	"1111111011000100001111111",
	"1000001001110010001000001",
	"1011101011011100101011101",
	"1011101000100110101011101",
	"1011101001010010001011101",
	"1000001010101110001000001",
	"1111111010101010101111111",
	"0000000001110001100000000",
	"1010001101101110100100101",
	"1100110010111001001101011",
	"1110001010110111100011101",
	"1011100011011000101101000",
	"1101011001010111101000001",
	"0010100010000101101100011",
	"1100111110010001001001101",
	"0011100111100100000111000",
	"1101111111011100111110010",
	"0000000010001000100010001",
	"1111111010101110101010001",
	"1000001001011011100010011",
	"1011101001000111111110011",
	"1011101001100111110010110",
	"1011101011010000000111011",
	"1000001001000100100110000",
	"1111111010011100110001001",
];

const QUIET_MODULES = 4;
const CODE_SHARE = 0.7;

export function drawPoster(ctx, w, h) {
	ctx.fillStyle = "#1f2348";
	ctx.fillRect(0, 0, w, h);

	const size = Math.min(w * CODE_SHARE, h * 0.5);
	const modules = QR_MATRIX.length + 2 * QUIET_MODULES;
	const module = size / modules;
	const left = (w - size) / 2;
	const top = (h - size) / 2;
	ctx.fillStyle = "#ffffff";
	ctx.fillRect(left, top, size, size);
	ctx.fillStyle = "#000000";
	QR_MATRIX.forEach((row, r) => {
		for (let c = 0; c < row.length; c++) {
			if (row[c] === "1") ctx.fillRect(left + (c + QUIET_MODULES) * module, top + (r + QUIET_MODULES) * module, module + 0.5, module + 0.5);
		}
	});

	ctx.fillStyle = "#ffffff";
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.font = `600 ${Math.round(w * 0.09)}px system-ui, sans-serif`;
	ctx.fillText("Undroid camera", w / 2, top / 2);
	ctx.font = `${Math.round(w * 0.045)}px system-ui, sans-serif`;
	ctx.fillText("undroid.run", w / 2, top + size + (h - top - size) / 2);
}
