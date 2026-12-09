import { test } from "node:test";
import assert from "node:assert/strict";
import { syncWhenHidden } from "../../web/disk-sync.js";

function page() {
	const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
	const win = new EventTarget();
	const syncs = [];
	syncWhenHidden(async (opts) => { syncs.push(opts); return true; }, doc, win);
	return {
		show: (state) => {
			doc.visibilityState = state;
			doc.dispatchEvent(new Event("visibilitychange"));
		},
		leave: () => win.dispatchEvent(new Event("pagehide")),
		syncs: () => syncs.length,
		timeouts: () => syncs.map((o) => o?.timeout),
	};
}

test("hiding the page writes the guest's disks, showing it again writes nothing", () => {
	const p = page();
	p.show("hidden");
	p.show("visible");
	assert.equal(p.syncs(), 1);
});

test("leaving the page writes the guest's disks, even from a hidden tab", () => {
	const p = page();
	p.leave();
	assert.equal(p.syncs(), 1);
	p.show("hidden");
	p.leave();
	assert.equal(p.syncs(), 3);
});

test("a hidden page's sync asks unkernel for a one-minute timeout", () => {
	const p = page();
	p.show("hidden");
	p.leave();
	assert.deepEqual(p.timeouts(), [60_000, 60_000]);
});
