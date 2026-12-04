import { test } from "node:test";
import assert from "node:assert/strict";
import { AgentError } from "../../web/agent/core.js";
import { createReadiness } from "../../web/agent/readiness.js";

const tick = () => new Promise((r) => setImmediate(r));

function make() {
	const clock = { t: 0 };
	const ids = ["a", "b", "c", "d"];
	const r = createReadiness({ now: () => clock.t, newId: () => ids.shift() });
	return { r, clock };
}

test("phases move loading, kernel, booting, ready with a string boot id", () => {
	const { r, clock } = make();
	assert.equal(r.phase, "loading");
	assert.equal(r.bootId, null);
	clock.t = 1000;
	r.set("kernel");
	assert.equal(r.phase, "kernel");
	assert.equal(r.bootId, "a");
	r.set("booting");
	assert.equal(r.phase, "booting");
	assert.equal(r.bootId, "a");
	assert.ok(r.isCurrent("a"));
	clock.t = 13_500;
	r.markReady("a");
	assert.equal(r.phase, "ready");
	assert.equal(r.bootSecs, 12.5);
});

test("restart gives a new boot id and stays restarting until markReady with that id", () => {
	const { r, clock } = make();
	r.set("kernel");
	r.set("booting");
	r.markReady("a");
	clock.t = 100_000;
	const id = r.restart();
	assert.equal(id, "b");
	assert.equal(r.phase, "restarting");
	assert.equal(r.bootId, "b");
	assert.equal(r.bootSecs, null);
	assert.equal(r.isCurrent("a"), false);
	clock.t = 130_000;
	r.markReady(id);
	assert.equal(r.phase, "ready");
	assert.equal(r.bootSecs, 30);
});

test("markReady with an old boot id is ignored", () => {
	const { r } = make();
	r.set("kernel");
	r.set("booting");
	r.markReady("a");
	r.restart();
	r.markReady("a");
	assert.equal(r.phase, "restarting");
});

test("markReady is ignored outside booting and restarting", () => {
	const { r } = make();
	r.set("kernel");
	r.markReady("a");
	assert.equal(r.phase, "kernel");
	r.set("error", "boom");
	r.markReady("a");
	assert.equal(r.phase, "error");
	assert.equal(r.lastError, "boom");
});

test("locked and idle are final", () => {
	for (const final of ["locked", "idle"]) {
		const { r } = make();
		r.set(final);
		r.set("error", "x");
		r.set("kernel");
		assert.equal(r.restart(), null);
		assert.equal(r.phase, final);
		assert.equal(r.lastError, null);
	}
});

test("whenReady resolves false on timeout and on error", async () => {
	const { r } = make();
	assert.equal(await r.whenReady(20), false);
	const waiting = r.whenReady(10_000);
	r.set("error", "boom");
	assert.equal(await waiting, false);
	assert.throws(() => r.whenReady(Infinity), (e) => e instanceof AgentError && e.code === "BAD_ARGS");
});

test("whenReady resolves true when ready", async () => {
	const { r } = make();
	r.set("kernel");
	r.set("booting");
	const waiting = r.whenReady(10_000);
	r.markReady("a");
	assert.equal(await waiting, true);
	assert.equal(await r.whenReady(0), true);
});

test("untilReady waits for the next ready and rejects on error", async () => {
	const { r } = make();
	r.set("kernel");
	r.set("booting");
	let done = false;
	const first = r.untilReady().then(() => (done = true));
	await tick();
	assert.equal(done, false);
	r.markReady("a");
	await first;
	await r.untilReady();
	r.restart();
	const second = r.untilReady();
	r.set("error", "boom");
	await assert.rejects(second, (e) => e instanceof AgentError && e.code === "NOT_READY");
	await assert.rejects(r.untilReady(), (e) => e instanceof AgentError && e.code === "NOT_READY");
});

test("onChange fires on each change and unsubscribes", () => {
	const { r } = make();
	const seen = [];
	const off = r.onChange((x) => seen.push(x.phase));
	r.set("kernel");
	r.set("booting");
	r.markReady("b");
	r.markReady("a");
	off();
	r.set("error", "x");
	assert.deepEqual(seen, ["kernel", "booting", "ready"]);
});
