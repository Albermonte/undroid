// SPDX-License-Identifier: MIT
import { inCidr, parseCidr, parseIp } from "./ip.js";

// Cloudflare publishes its edge ranges at https://www.cloudflare.com/ips/
const ranges = `173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22
141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22
198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22
2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32`.split(/\s+/).map(parseCidr);
const isEdge = (ip) => ip && ranges.some((range) => inCidr(ip, range));

export async function cloudflareDenied(host, error, opening = false) {
	// Workers can return a generic socket-open error. Once open, only investigate
	// an explicit address refusal, never an application's later reset.
	if (!opening && !/cannot connect to the specified address/i.test(String(error?.message))) return false;
	const literal = parseIp(host);
	if (literal) return isEdge(literal);
	// The Workers error also covers hostnames resolving to private addresses.
	try {
		const answers = await Promise.all(["A", "AAAA"].map(async (type) => {
			const url = new URL("https://cloudflare-dns.com/dns-query");
			url.search = new URLSearchParams({ name: host, type }).toString();
			const response = await fetch(url, { headers: { Accept: "application/dns-json" }, signal: AbortSignal.timeout(2000) });
			if (!response.ok) throw new Error("DNS unavailable");
			const json = /** @type {{Status: number, Answer?: {type: number, data: string}[]}} */ (await response.json());
			if (json.Status !== 0) throw new Error("DNS resolution failed");
			return (json.Answer ?? []).filter((rr) => rr.type === 1 || rr.type === 28).map((rr) => parseIp(rr.data));
		}));
		const addresses = answers.flat();
		return addresses.length > 0 && addresses.every(isEdge);
	} catch {
		return false;
	}
}
