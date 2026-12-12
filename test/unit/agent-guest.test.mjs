import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentError } from "../../web/agent/core.js";
import {
	sq,
	inAndroid,
	classifyExit,
	stripMarks,
	capOutput,
	logcatCmd,
	crashesCmd,
	parseCrashes,
	parseUiDump,
	changedPackage,
	LIST_PACKAGES,
	ANDROID_ENV,
	CLASSPATH_FILE,
	classpathEnv,
	NOINIT_MARK,
	TIMEOUT_MARK,
	PRINT_INIT_PID,
	userReady,
} from "../../web/agent/guest.js";

function classpathWords(text) {
	const dir = mkdtempSync(join(tmpdir(), "undroid-classpath-"));
	try {
		const file = join(dir, "classpath");
		writeFileSync(file, text);
		const out = execFileSync("sh", ["-c", `cd "$1" && printf '%s\\n' ${classpathEnv(file)}`, "sh", dir], { encoding: "utf8" });
		return out.split("\n").filter(Boolean);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const isBadArgs = (e) => e instanceof AgentError && e.code === "BAD_ARGS";

test("sq quotes single quotes", () => {
	assert.equal(sq("it's"), `'it'\\''s'`);
	assert.equal(sq(""), "''");
});

test("inAndroid builds the script the plan describes", () => {
	const script = inAndroid("getprop", { timeoutS: 30, maxBytes: 1024 });
	for (const part of [
		"command -v nsenter",
		"env -i",
		"ANDROID_ART_ROOT=/apex/com.android.art",
		"/android/data/system/environ/classpath",
		`-t "$IPID" -m -p -u -r -w /system/bin/sh -c 'getprop'`,
		"setsid",
		"mktemp -d",
		"tail -c 1025",
		"sleep 30",
		"kill -KILL -",
		`${NOINIT_MARK} >&2`,
		"exit 3",
		TIMEOUT_MARK,
	]) {
		assert.ok(script.includes(part), `missing ${part}`);
	}
	assert.ok(!script.includes("/system/bin/timeout"));
	execFileSync("sh", ["-n", "-c", script]);
	execFileSync("sh", ["-n", "-c", inAndroid(`echo 'a' "$B" | grep -c x; exit 4`, { timeoutS: 5, maxBytes: 10 })]);
});

test("PRINT_INIT_PID prints the pid of Android's second-stage init", () => {
	const ps = `ps() { echo "PID COMMAND"; echo "1 /init first_stage"; echo "318 /system/bin/init second_stage"; }`;
	assert.equal(execFileSync("sh", ["-c", `${ps}; ${PRINT_INIT_PID}`], { encoding: "utf8" }), "318\n");
});

function userReadyWhen(state, credential) {
	const fakeCmd = `cmd() { case "$1" in activity) [ -n "$STATE" ] && echo "$STATE" || echo "Can't find service: activity" >&2 ;; lock_settings) case "$CREDENTIAL" in none) return 0 ;; pin) echo "User has a lock credential, but old credential was not provided" >&2; return 255 ;; *) echo "Error while executing command: verify" >&2; return 255 ;; esac ;; esac; }`;
	const script = `${fakeCmd}; if ${userReady("cmd")}; then echo ready; else echo waiting; fi`;
	return execFileSync("sh", ["-c", script], { encoding: "utf8", env: { ...process.env, STATE: state, CREDENTIAL: credential } }).trim();
}

test("userReady waits for user 0 to unlock unless a lock screen credential holds it locked", () => {
	assert.equal(userReadyWhen("RUNNING_UNLOCKED", "none"), "ready");
	assert.equal(userReadyWhen("RUNNING_LOCKED", "pin"), "ready");
	assert.equal(userReadyWhen("RUNNING_LOCKED", "none"), "waiting");
	assert.equal(userReadyWhen("RUNNING_LOCKED", "error"), "waiting");
	assert.equal(userReadyWhen("RUNNING_UNLOCKING", "none"), "waiting");
	assert.equal(userReadyWhen("BOOTING", "pin"), "waiting");
	assert.equal(userReadyWhen("", "none"), "waiting");
});

test("ANDROID_ENV has init.environ.rc's exports", () => {
	for (const v of ["EXTERNAL_STORAGE=/sdcard", "ASEC_MOUNTPOINT=/mnt/asec", "ANDROID_BOOTLOGO=1", "ANDROID_STORAGE=/storage"]) {
		assert.ok(ANDROID_ENV.includes(v), v);
	}
});

test("ANDROID_ENV reads every class path, digits in names included", () => {
	assert.ok(ANDROID_ENV.endsWith(classpathEnv(CLASSPATH_FILE)));
	assert.deepEqual(classpathWords("export BOOTCLASSPATH /a.jar:/b.jar\nexport DEX2OATBOOTCLASSPATH /a.jar\nexport SYSTEMSERVERCLASSPATH /s.jar\nexport STANDALONE_SYSTEMSERVER_JARS /apex/x/y.jar\n"), [
		"BOOTCLASSPATH=/a.jar:/b.jar",
		"DEX2OATBOOTCLASSPATH=/a.jar",
		"SYSTEMSERVERCLASSPATH=/s.jar",
		"STANDALONE_SYSTEMSERVER_JARS=/apex/x/y.jar",
	]);
});

test("ANDROID_ENV drops class path lines that would add words, globs or other variables", () => {
	const planted = [
		"export BOOTCLASSPATH /a.jar /bin/touch /tmp/pwned",
		"export SYSTEMSERVERCLASSPATH /s.jar:/*",
		"export DEX2OATBOOTCLASSPATH /a.jar;id",
		"export LD_PRELOAD /data/local/tmp/x.so",
		"export PATH /data/local/tmp",
		"export BOOTCLASSPATH $(id)",
		"BOOTCLASSPATH=/a.jar",
	];
	assert.deepEqual(classpathWords(`${planted.join("\n")}\nexport BOOTCLASSPATH /apex/a.jar\n`), ["BOOTCLASSPATH=/apex/a.jar"]);
});

test("ANDROID_ENV skips a class path that is not a regular file instead of blocking on it", () => {
	const dir = mkdtempSync(join(tmpdir(), "undroid-classpath-"));
	try {
		const fifo = join(dir, "fifo");
		execFileSync("mkfifo", [fifo]);
		const real = join(dir, "real");
		writeFileSync(real, "export BOOTCLASSPATH /apex/a.jar\n");
		const link = join(dir, "link");
		symlinkSync(real, link);
		for (const file of [fifo, link, dir]) {
			const out = execFileSync("sh", ["-c", `printf '%s\\n' ${classpathEnv(file)}`], { encoding: "utf8", timeout: 5000 });
			assert.equal(out.trim(), "", file);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("classifyExit keeps a command's own exit codes", () => {
	assert.equal(classifyExit({ exitCode: 3, stderr: "" }), null);
	assert.equal(classifyExit({ exitCode: 3, stderr: `${NOINIT_MARK}\n` }), "noinit");
	assert.equal(classifyExit({ exitCode: 124, stderr: "x\n" }), null);
	assert.equal(classifyExit({ exitCode: 124, stderr: `x\n${TIMEOUT_MARK}\n` }), "timeout");
	assert.equal(classifyExit({ exitCode: 0, stderr: `${TIMEOUT_MARK}\nlater\n` }), null);
	assert.equal(classifyExit({ exitCode: null, stderr: "" }), null);
});

test("stripMarks removes only the mark lines", () => {
	assert.equal(stripMarks(`warn\n${TIMEOUT_MARK}\n`), "warn\n");
	assert.equal(stripMarks(`${NOINIT_MARK}\n`), "");
	assert.equal(stripMarks("plain"), "plain");
});

test("capOutput keeps the last bytes and flags truncation", () => {
	assert.deepEqual(capOutput("0123456789abc", 10), { text: "3456789abc", truncated: true });
	assert.deepEqual(capOutput("short", 10), { text: "short", truncated: false });
	assert.deepEqual(capOutput("aéb", 2), { text: "b", truncated: true });
	assert.deepEqual(capOutput("aéb", 3), { text: "éb", truncated: true });
});

test("logcatCmd builds dump, tail, since, tag and clear forms", () => {
	const tagged = logcatCmd({ lines: 50, tags: ["ActivityManager"], level: "W" });
	assert.ok(tagged.startsWith("logcat -d -v threadtime"));
	assert.ok(!tagged.includes("-t "), "logcat's -t counts lines before the tag filter");
	assert.ok(tagged.endsWith(`'ActivityManager':W '*:S' | tail -n 50`));
	assert.ok(!logcatCmd({ level: "E" }).includes("-t "));
	assert.ok(logcatCmd({ level: "E" }).endsWith(`'*:E' | tail -n 200`));
	assert.ok(logcatCmd({}).includes("-t 200"));
	assert.ok(!logcatCmd({}).includes("tail"));
	assert.ok(logcatCmd({ pkg: "com.a", lines: 9 }).includes("-t 9"));
	assert.equal(logcatCmd({ clear: true }), "logcat -c");
	const since = logcatCmd({ since: "12-04 10:00:00.000", buffer: "crash", level: "E" });
	assert.ok(since.includes(`-T '12-04 10:00:00.000'`));
	assert.ok(since.includes(`-b 'crash'`));
	assert.ok(since.includes(`'*:E'`));
	assert.ok(logcatCmd({ pkg: "com.a" }).includes(`--pid=$(pidof 'com.a')`));
	assert.throws(() => logcatCmd({ pkg: "a;rm" }), isBadArgs);
	assert.throws(() => logcatCmd({ level: "X" }), isBadArgs);
});

test("crashesCmd and parseCrashes split the three sections", () => {
	const cmd = crashesCmd({ pkg: "com.a" });
	assert.ok(cmd.includes("logcat -d -b crash -v threadtime"));
	assert.ok(cmd.includes(`grep -F -e 'com.a'`));
	assert.ok(cmd.includes("/data/anr") && cmd.includes("/data/tombstones"));
	assert.throws(() => crashesCmd({ pkg: "$(x)" }), isBadArgs);
	execFileSync("sh", ["-n", "-c", cmd]);
	const out = [
		"=== crash",
		"--------- beginning of crash",
		"12-04 10:00:00.000  1  1 E AndroidRuntime: FATAL EXCEPTION: main",
		"=== anr",
		"total 4",
		"-rw------- 1 system system 100 2026-12-04 10:00 anr_2026",
		"=== tombstones",
		"",
	].join("\n");
	assert.deepEqual(parseCrashes(out), {
		crash: ["12-04 10:00:00.000  1  1 E AndroidRuntime: FATAL EXCEPTION: main"],
		anr: ["-rw------- 1 system system 100 2026-12-04 10:00 anr_2026"],
		tombstones: [],
	});
});

const DUMP = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">` +
	`<node index="0" text="" resource-id="" class="android.widget.FrameLayout" content-desc="" clickable="false" bounds="[0,0][540,960]">` +
	`<node index="0" text="OK" resource-id="android:id/button1" class="android.widget.Button" content-desc="" clickable="true" bounds="[10,20][110,80]" />` +
	`<node index="1" text="Tom &amp; Jerry" resource-id="" class="android.widget.TextView" content-desc="" clickable="false" bounds="[0,100][540,140]" />` +
	`</node></hierarchy>`;

test("parseUiDump reads bounds, text and ids, and drops static empty nodes", () => {
	const { nodes, truncated } = parseUiDump(DUMP, {});
	assert.equal(truncated, false);
	assert.equal(nodes.length, 2);
	assert.deepEqual(nodes[0], {
		text: "OK",
		id: "android:id/button1",
		desc: "",
		cls: "android.widget.Button",
		bounds: [10, 20, 110, 80],
		clickable: true,
		depth: 1,
	});
	assert.equal(nodes[1].text, "Tom & Jerry");
	assert.deepEqual(parseUiDump(DUMP, { maxNodes: 1 }).nodes.length, 1);
	assert.equal(parseUiDump(DUMP, { maxNodes: 1 }).truncated, true);
	assert.equal(parseUiDump(DUMP, { interactiveOnly: false }).nodes.length, 3);
});

test("parseUiDump reads nodes that have children", () => {
	const xml = `<hierarchy rotation="0">` +
		`<node index="0" text="" resource-id="" class="android.widget.LinearLayout" content-desc="" clickable="true" bounds="[0,100][540,200]">` +
		`<node index="0" text="Network &amp; internet" resource-id="android:id/title" class="android.widget.TextView" content-desc="" clickable="false" bounds="[20,110][300,140]" />` +
		`</node></hierarchy>`;
	const { nodes } = parseUiDump(xml, {});
	assert.equal(nodes.length, 2);
	assert.equal(nodes[0].clickable, true);
	assert.equal(nodes[0].depth, 0);
	assert.equal(nodes[1].depth, 1);
	assert.equal(nodes[1].text, "Network & internet");
});

test("changedPackage finds the installed or updated app", () => {
	const a1 = "package:/data/app/~~a==/com.a-1==/base.apk=com.a";
	const a2 = "package:/data/app/~~c==/com.a-2==/base.apk=com.a";
	const b = "package:/data/app/~~b==/com.b-2==/base.apk=com.b";
	assert.equal(LIST_PACKAGES, "cmd package list packages -f -3");
	assert.equal(changedPackage(a1, `${a1}\n${b}\n`), "com.b");
	assert.equal(changedPackage(`${a1}\n${b}`, `${a2}\n${b}`), "com.a");
	assert.equal(changedPackage(`${a1}\n${b}`, `${a1}\n${b}`), null);
	assert.equal(changedPackage(a1, `${a2}\n${b}`), null);
});
