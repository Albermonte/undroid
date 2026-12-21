// SPDX-License-Identifier: MIT

/** @typedef {{ v: 4, n: number } | { v: 6, n: bigint }} Ip */

const IPV4_PART = /^(0x[0-9a-f]+|0[0-7]*|[1-9][0-9]*)$/i;
const DOTTED_QUAD = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const HEX_GROUP = /^[0-9a-f]{1,4}$/i;

/** IPv4 in every inet_aton spelling: 1 to 4 parts, each decimal, octal (leading 0) or hex (0x). */
function parseIpv4(text) {
	const parts = text.split(".");
	if (parts.length > 4 || !parts.every((p) => IPV4_PART.test(p))) return null;
	const values = parts.map((p) => /^0x/i.test(p) ? parseInt(p.slice(2), 16) : p.length > 1 && p[0] === "0" ? parseInt(p, 8) : Number(p));
	const lastBits = 8 * (5 - parts.length);
	const last = values[values.length - 1];
	if (last >= 2 ** lastBits || values.slice(0, -1).some((x) => x > 255)) return null;
	let n = 0;
	for (const x of values.slice(0, -1)) n = n * 256 + x;
	return n * 2 ** lastBits + last;
}

function groupsOf(text) {
	if (!text) return [];
	const groups = [];
	const parts = text.split(":");
	for (let i = 0; i < parts.length; i++) {
		const p = parts[i];
		if (i === parts.length - 1 && p.includes(".")) {
			if (!DOTTED_QUAD.test(p)) return null;
			const n = parseIpv4(p);
			groups.push(Math.floor(n / 65536), n % 65536);
		} else if (HEX_GROUP.test(p)) groups.push(parseInt(p, 16));
		else return null;
	}
	return groups;
}

function parseIpv6(text) {
	const halves = text.split("::");
	if (halves.length > 2) return null;
	const head = groupsOf(halves[0]);
	const tail = halves.length === 2 ? groupsOf(halves[1]) : [];
	if (!head || !tail) return null;
	if (halves.length === 2 && halves[0].includes(".")) return null;
	const count = head.length + tail.length;
	if (halves.length === 1 ? count !== 8 : count > 7) return null;
	const groups = [...head, ...Array(8 - count).fill(0), ...tail];
	return groups.reduce((n, g) => (n << 16n) | BigInt(g), 0n);
}

/** @returns {Ip | null} */
export function parseIp(text) {
	let t = String(text).trim();
	const bracketed = /^\[(.*)\]$/.exec(t);
	if (bracketed) t = bracketed[1];
	if (t.includes(":")) {
		t = t.replace(/%[^%]*$/, "");
		const n = parseIpv6(t);
		return n === null ? null : { v: 6, n };
	}
	if (bracketed) return null;
	const n = parseIpv4(t.replace(/\.$/, ""));
	return n === null ? null : { v: 4, n };
}

function blockedIpv4(n) {
	const a = Math.floor(n / 2 ** 24), b = Math.floor(n / 2 ** 16) % 256;
	return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) ||
		(a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) ||
		(a === 198 && (b === 18 || b === 19));
}

const LOW32 = 0xffffffffn;
const NAT64 = 0x64ff9b0000000000000000n;
const NAT64_LOCAL = 0x64ff9b0001n;

/** The IPv4 address an IPv6 one carries: IPv4-mapped, IPv4-compatible, NAT64 (RFC 6052 /96 and /48). */
function embeddedIpv4(n) {
	const top96 = n >> 32n;
	if (top96 === 0xffffn || top96 === 0n || top96 === NAT64) return Number(n & LOW32);
	if (n >> 80n === NAT64_LOCAL) return Number((((n >> 64n) & 0xffffn) << 16n) | ((n >> 40n) & 0xffffn));
	return null;
}

/** Private, loopback, link-local, CGNAT, multicast and reserved ranges, IPv4 inside IPv6 included. */
export function blockedIp(ip) {
	if (ip.v === 4) return blockedIpv4(ip.n);
	const v4 = embeddedIpv4(ip.n);
	if (v4 !== null) return blockedIpv4(v4);
	const top10 = ip.n >> 118n;
	return ip.n >> 121n === 0x7en || top10 === 0x3fan || top10 === 0x3fbn || ip.n >> 120n === 0xffn;
}

/** @returns {{ ip: Ip, bits: number } | null} */
export function parseCidr(text) {
	const m = /^([^/]+)\/(\d{1,3})$/.exec(String(text).trim());
	const ip = m && parseIp(m[1]);
	if (!ip) return null;
	const bits = Number(m[2]);
	return bits <= (ip.v === 4 ? 32 : 128) ? { ip, bits } : null;
}

function asIpv4(ip) {
	if (ip.v === 4) return ip;
	const v4 = embeddedIpv4(ip.n);
	return v4 === null ? null : { v: 4, n: v4 };
}

/** IPv4 ranges also match an IPv6 address that carries an IPv4 one (mapped, compatible, NAT64). */
export function inCidr(ip, cidr) {
	const a = cidr.ip.v === 4 ? asIpv4(ip) : ip;
	if (!a || a.v !== cidr.ip.v) return false;
	const width = BigInt(a.v === 4 ? 32 : 128);
	const shift = width - BigInt(cidr.bits);
	return BigInt(a.n) >> shift === BigInt(cidr.ip.n) >> shift;
}

/** The network a client's opens count against: its IPv4 address, or its IPv6 /64 (one subscriber, however many addresses it rotates through). */
export function clientNetwork(text) {
	const ip = parseIp(text);
	if (!ip || ip.v === 4) return String(text).trim();
	const top = ip.n >> 64n;
	return `${[48n, 32n, 16n, 0n].map((s) => ((top >> s) & 0xffffn).toString(16)).join(":")}::/64`;
}
