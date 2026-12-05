// SPDX-License-Identifier: MIT
import { networkInterfaces } from "node:os";
import { blockedIp, inCidr, parseCidr, parseIp } from "../../cloudflare/ip.js";

/** A `--block` value: a CIDR range, or one address. */
export function parseBlock(text) {
	const range = parseCidr(text);
	if (range) return range;
	const ip = parseIp(String(text).trim());
	return ip && { ip, bits: ip.v === 4 ? 32 : 128 };
}

/**
 * This computer's own networks, for the relay to refuse: each interface's
 * address and subnet, the /48 around a global IPv6 address (its sibling /64s)
 * and the `--block` ranges. The interfaces are read on every call, so a new
 * Wi-Fi or VPN is covered.
 * @param {string} address
 * @param {{ blocks?: string[], interfaces?: () => NodeJS.Dict<import("node:os").NetworkInterfaceInfo[]> }} [opts]
 */
export function localBlocked(address, { blocks = [], interfaces = networkInterfaces } = {}) {
	const ip = parseIp(address);
	if (!ip) return false;
	const ranges = blocks.map(parseBlock).filter(Boolean);
	for (const list of Object.values(interfaces())) {
		for (const nic of list ?? []) {
			const own = parseIp(nic.address);
			if (!own) continue;
			ranges.push({ ip: own, bits: own.v === 4 ? 32 : 128 });
			const subnet = parseCidr(nic.cidr ?? "");
			if (subnet) ranges.push(subnet);
			if (own.v === 6 && !blockedIp(own)) ranges.push({ ip: own, bits: 48 });
		}
	}
	return ranges.some((range) => inCidr(ip, range));
}
