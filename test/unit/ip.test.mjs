import { test } from "node:test";
import assert from "node:assert/strict";
import { parseIp, parseCidr, inCidr } from "../../cloudflare/ip.js";
import { blockedHost } from "../../cloudflare/wisp.js";

test("blockedHost catches every loopback and private spelling", () => {
	for (const h of ["0:0:0:0:0:0:0:1", "0::1", "::0:1", "[::1]", "0:0:0:0:0:ffff:7f00:1", "::ffff:127.0.0.1",
		"::127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::a00:1", "64:ff9b:1:7f00:0:100::", "127.1", "0x7f000001",
		"2130706433", "017700000001", "0x7f.1", "fe80::1%en0", "fec0::1", "fd00::1", "ff02::1", "::", "0.0.0.0",
		"10.1.2.3", "100.64.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "198.18.0.1", "224.0.0.1", "localhost", "a.local"])
		assert.equal(blockedHost(h), true, h);
});

test("blockedHost lets public addresses and names through", () => {
	for (const h of ["8.8.8.8", "1.1.1.1", "2606:4700::1111", "64:ff9b::808:808", "::ffff:8.8.8.8", "example.com", "1e100.net"])
		assert.equal(blockedHost(h), false, h);
});

test("parseIp reads the numeric value", () => {
	assert.deepEqual(parseIp("127.1"), { v: 4, n: 0x7f000001 });
	assert.deepEqual(parseIp("[::1]"), { v: 6, n: 1n });
	assert.deepEqual(parseIp("::ffff:1.2.3.4"), { v: 6, n: 0xffff01020304n });
	assert.equal(parseIp("example.com"), null);
	assert.equal(parseIp("1.2.3.4.5"), null);
	assert.equal(parseIp("256.0.0.1"), null);
	assert.equal(parseIp("1:2:3:4:5:6:7:8:9"), null);
	assert.equal(parseIp("1::2::3"), null);
	assert.equal(parseIp(""), null);
});

test("inCidr", () => {
	assert.equal(inCidr(parseIp("203.0.113.9"), parseCidr("203.0.113.0/24")), true);
	assert.equal(inCidr(parseIp("203.0.114.9"), parseCidr("203.0.113.0/24")), false);
	assert.equal(inCidr(parseIp("2001:db8:1:2::5"), parseCidr("2001:db8:1::/48")), true);
	assert.equal(inCidr(parseIp("8.8.8.8"), parseCidr("2001:db8::/32")), false);
	assert.equal(parseCidr("10.0.0.0/33"), null);
	assert.equal(parseCidr("nope/8"), null);
});
