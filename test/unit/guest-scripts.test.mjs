import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const busybox = spawnSync("busybox", ["true"]).error ? undefined : "busybox";
const opts = { skip: busybox ? false : "busybox is not installed (sudo apt-get install busybox)" };

const docker = (name) => new URL(`../../docker/${name}`, import.meta.url).pathname;
const ash = (script, input) => spawnSync("busybox", ["ash", "-c", script], { input, encoding: "utf8", env: { PATH: process.env.PATH } });
const lines = (text) => text.split("\n").filter(Boolean);
const shellFunction = (script, name) => {
	const text = readFileSync(docker(script), "utf8");
	return new RegExp(`^${name}\\(\\) \\{(?:.*\\}$|\\n[\\s\\S]*?^\\}$)`, "m").exec(text)?.[0] ?? "";
};
const installFunctions = ["apath", "select_apks", "write_splits"].map((name) => shellFunction("android-install.sh", name)).join("\n");

const BUNDLETOOL = [
	"d/splits/base-master.apk",
	"d/splits/base-arm64_v8a.apk",
	"d/splits/base-armeabi_v7a.apk",
	"d/splits/base-x86_64.apk",
	"d/standalones/standalone-armeabi_v7a_hdpi.apk",
];

const select = (names) => ash(`${installFunctions}\nselect_apks`, names.join("\n"));

test("android-install.sh defines the functions the tests cut out", () => {
	for (const name of ["apath", "select_apks", "write_splits"]) assert.ok(shellFunction("android-install.sh", name).startsWith(`${name}()`), name);
});

const cases = [
	["APKMirror .apkm keeps base and arm64 splits", ["d/base.apk", "d/split_config.arm64_v8a.apk", "d/split_config.armeabi_v7a.apk", "d/split_config.en.apk"], 0, ["d/base.apk", "d/split_config.arm64_v8a.apk", "d/split_config.en.apk"]],
	["bundletool .apks drops other ABIs and standalones/", BUNDLETOOL, 0, ["d/splits/base-master.apk", "d/splits/base-arm64_v8a.apk"]],
	["a bundletool set with only standalones/ installs its APK", ["d/standalones/standalone-arm64_v8a.apk"], 0, ["d/standalones/standalone-arm64_v8a.apk"]],
	["a 32-bit-only bundletool bundle has no matching ABI", ["d/splits/base-master.apk", "d/splits/base-armeabi_v7a.apk"], 1, []],
	["a bundle without ABI splits installs whole", ["d/base.apk", "d/config.xxhdpi.apk"], 0, ["d/base.apk", "d/config.xxhdpi.apk"]],
	["a name with a space stays one entry", ["d/My App.apk", "d/split_config.arm64_v8a.apk"], 0, ["d/My App.apk", "d/split_config.arm64_v8a.apk"]],
];
for (const [name, input, status, want] of cases) {
	test(`android-install.sh select_apks: ${name}`, opts, () => {
		const r = select(input);
		assert.equal(r.status, status, r.stderr);
		assert.deepEqual(lines(r.stdout), want);
	});
}

test("android-install.sh write_splits passes each file name as one argument", opts, (t) => {
	const dir = mkdtempSync(join(tmpdir(), "undroid-install-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const names = ["My App.apk", "split_config.arm64_v8a.apk"];
	for (const n of names) writeFileSync(join(dir, n), "x");
	const r = ash(`${installFunctions}
		pm() { printf '%s\\n' "$*" | tr ' ' '_' >> "${dir}/log"; echo Success; }
		PM=pm
		fail() { echo "fail: $1"; exit 1; }
		write_splits 7 "$(printf '%s\\n' "${dir}/My App.apk" "${dir}/split_config.arm64_v8a.apk")"`);
	assert.equal(r.status, 0, r.stdout + r.stderr);
	const writes = lines(readFileSync(join(dir, "log"), "utf8"));
	assert.equal(writes.length, 2, r.stdout);
	assert.match(writes[0], /_7_1-My_App\.apk_/);
	assert.match(writes[1], /_7_2-split_config\.arm64_v8a\.apk_/);
});

test("android-install.sh write_splits abandons the session when a write fails", opts, (t) => {
	const dir = mkdtempSync(join(tmpdir(), "undroid-install-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, "a.apk"), "x");
	const r = ash(`${installFunctions}
		pm() { echo "$1" >> "${dir}/log"; echo Failure; }
		PM=pm
		fail() { echo "fail: $1"; exit 1; }
		write_splits 7 "${dir}/a.apk"`);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /fail: writing a\.apk: .*Failure/s);
	assert.deepEqual(lines(readFileSync(join(dir, "log"), "utf8")), ["install-write", "install-abandon"]);
});

const stage = shellFunction("android-chroot.sh", "stage");

test("android-chroot.sh stage reports ok for a successful command with long output", opts, () => {
	assert.ok(stage.startsWith("stage()"));
	// this busybox build has no %N, which makes the timing arithmetic divide by zero
	const r = ash(`set -o pipefail\ndate() { echo 0; }\n${stage}\nstage long seq 1 200000\nstage short seq 1 5\nstage bad sh -c 'seq 1 100; exit 3'`);
	const report = lines(r.stdout).filter((l) => l.startsWith("STAGE"));
	assert.match(report[0], /^STAGE long: ok \(rc 0,/);
	assert.match(report[1], /^STAGE short: ok \(rc 0,/);
	assert.match(report[2], /^STAGE bad: FAIL \(rc 3,/);
	assert.equal(lines(r.stdout).filter((l) => /^\d+$/.test(l)).length, 25 + 5 + 25);
});

/**
 * Runs a whole guest script against a fake Android in a temporary folder.
 * `phone` is shell code that answers what the script runs inside Android ($*).
 */
function guest(t, script, args, { phone = ":", prelude = "", files = {}, env = {} }) {
	const dir = mkdtempSync(join(tmpdir(), "undroid-guest-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	for (const [name, body] of Object.entries({ "android/data/misc/.keep": "", "android/data/local/tmp/.keep": "", "tmp/.keep": "", ...files })) {
		mkdirSync(dirname(join(dir, name)), { recursive: true });
		writeFileSync(join(dir, name), body);
		if (body.startsWith("#!")) chmodSync(join(dir, name), 0o755);
	}
	const text = readFileSync(docker(script), "utf8")
		.replaceAll("/mnt/host/", `${dir}/host/`).replaceAll(" /tmp/", ` ${dir}/tmp/`)
		.replaceAll("/android/data", `${dir}/android/data`).replace("A=/android\n", `A=${dir}/android\n`);
	const r = spawnSync("busybox", ["ash", "-c", `
		ps() { echo "7 /system/bin/init second_stage"; }
		phone() { ${phone}\n }
		nsenter() { while [ "$1" != -w ]; do shift; done; shift; echo "$*" >> ${dir}/calls; phone "$@"; }
		chown() { :; }
		${prelude}
		${text}`, script, ...args.map((arg) => arg.replace("/android/", `${dir}/android/`))], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
	return { ...r, dir, calls: existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8") : "" };
}

const APP = "/android/data/local/tmp/game.xapk";
const OBB = "android/data/media/0/Android/obb";
const game = {
	files: { "android/data/local/tmp/game.xapk": "zip" },
	phone: `case "$*" in
		*boot_completed) echo 1 ;;
		*install-create*) echo "Success: created install session [5]" ;;
		*install-write*|*install-commit*) echo Success ;;
		esac`,
	// unzip -q -o FILE -d DIR
	prelude: `unzip() { mkdir -p "$5/Android/obb/com.game" && echo apk > "$5/base.apk" && echo data > "$5/Android/obb/com.game/main.obb"; }`,
};

test("android-install.sh puts an .xapk's game data next to what the game already had", opts, (t) => {
	const r = guest(t, "android-install.sh", [APP], {
		...game,
		prelude: `${game.prelude}\nstat() { echo 10050; }\nchown() { [ "$1" != -hR ] || { cp "$3/main.obb" "$3/owned"; echo "$2" > "$3/owner"; }; }`,
		files: { ...game.files, [`${OBB}/com.game/main.obb`]: "old", [`${OBB}/com.game/extra`]: "kept" },
	});
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.equal(readFileSync(join(r.dir, OBB, "com.game/main.obb"), "utf8"), "data\n");
	assert.equal(readFileSync(join(r.dir, OBB, "com.game/extra"), "utf8"), "kept");
	// the new files belong to the game's own user, which is who Android lets read them
	assert.equal(readFileSync(join(r.dir, OBB, "com.game/owned"), "utf8"), "data\n");
	assert.equal(readFileSync(join(r.dir, OBB, "com.game/owner"), "utf8"), "10050:1023\n");
});

test("android-install.sh says when a game is installed without its data", opts, (t) => {
	// a folder where the bundle has a file: that file cannot be placed, the other one can
	const r = guest(t, "android-install.sh", [APP], {
		...game,
		prelude: `${game.prelude.replace("; }", ' && echo two > "$5/Android/obb/com.game/patch.obb"; }')}
chown() { [ "$1" != -hR ] || ls "$3" > "$3/owned"; }`,
		files: { ...game.files, [`${OBB}/com.game/main.obb/old`]: "" },
	});
	assert.equal(r.status, 3, r.stdout);
	assert.match(r.stdout, /^Failure \[the app is installed, but not all of its game data: cp: .*main\.obb.*\]\n$/);
	assert.match(readFileSync(join(r.dir, OBB, "com.game/owned"), "utf8"), /patch\.obb/);
	assert.ok(!existsSync(join(r.dir, "android/data/local/tmp/game.d")));
});

test("android-install.sh says when a bundle does not fit", opts, (t) => {
	const r = guest(t, "android-install.sh", [APP], { ...game, prelude: 'unzip() { echo "unzip: write: No space left on device"; return 1; }' });
	assert.equal(r.status, 1, r.stdout);
	assert.match(r.stdout, /^Failure \[INSTALL_FAILED_INSUFFICIENT_STORAGE: /);
	assert.doesNotMatch(r.calls, /install-commit/);
});

test("android-install.sh runs its later steps when the game data cannot be placed", opts, (t) => {
	const calls = (files) => guest(t, "android-install.sh", [APP], { ...game, files: { ...game.files, ...files } }).calls;
	const placed = calls({});
	assert.match(placed, /install-commit 5\n[\s\S]+/);
	assert.equal(calls({ [`${OBB}/com.game/main.obb/old`]: "" }).replace(/\S*undroid-guest-\w+/g, ""), placed.replace(/\S*undroid-guest-\w+/g, ""));
});

test("android-chroot.sh exits 0 when the root is ready", opts, (t) => {
	const r = guest(t, "android-chroot.sh", ["none"], {
		prelude: "mountpoint() { :; }",
		files: { "android/data/system/environ/classpath": "export BOOTCLASSPATH /a.jar\n" },
	});
	assert.equal(r.status, 0, r.stdout + r.stderr);
});

const init = { files: { "android/system/bin/init": "#!/bin/sh\n", "host/android-chroot.sh": "#!/bin/sh\n" }, prelude: "mount() { exit 99; }\numount() { exit 99; }" };

test("android-init.sh does not start a blank phone when the page's data disk did not mount", opts, (t) => {
	const r = guest(t, "android-init.sh", [], { ...init, env: { REPORT: "0" } });
	assert.equal(r.status, 5, r.stdout);
	assert.match(r.stdout, /the data disk did not mount\n$/);
});

test("android-init.sh blames the data disk only when android-chroot.sh got to it", opts, (t) => {
	const page = (code) => guest(t, "android-init.sh", [], { ...init, env: { REPORT: "0" }, files: { ...init.files, "host/android-chroot.sh": `#!/bin/sh\nexit ${code}\n` } });
	const early = page(255);
	assert.equal(early.status, 1, early.stdout);
	assert.match(early.stdout, /android-chroot\.sh failed \(exit 255\)\n$/);
	const disk = page(5);
	assert.equal(disk.status, 5, disk.stdout);
	assert.match(disk.stdout, /the data disk did not mount\n$/);
});

test("android-chroot.sh exits 5 when the data disk does not mount", opts, (t) => {
	const chroot = (broken) => guest(t, "android-chroot.sh", ["none"], {
		prelude: `mountpoint() { return 1; }
mknod() { :; }
ln() { :; }
chmod() { :; }
blkid() { [ "$1" != /dev/wdd ] || echo 'LABEL="data"'; }
mount() { case "$*" in *"${broken} "*) return 255 ;; esac; }`,
	}).status;
	assert.equal(chroot("/dev/wdd"), 5);
	assert.equal(chroot("devpts"), 255);
});

test("android-init.sh stops when android-chroot.sh fails", opts, (t) => {
	const r = guest(t, "android-init.sh", [], { ...init, files: { ...init.files, "host/android-chroot.sh": "#!/bin/sh\nexit 32\n" } });
	assert.equal(r.status, 1, r.stdout);
	assert.match(r.stdout, /android-chroot\.sh failed \(exit 32\)\n$/);
});
