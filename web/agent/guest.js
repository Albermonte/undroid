// SPDX-License-Identifier: MIT

import { AgentError } from "./core.js";

export const NOINIT_MARK = "__UNDROID_NOINIT__";
export const TIMEOUT_MARK = "__UNDROID_TIMEOUT__";
export const EXIT_NOINIT = 3;
export const LIST_PACKAGES = "cmd package list packages -f -3";

const KILL_GRACE_S = 5;
const PKG = /^[A-Za-z0-9_.]+$/;
const LEVELS = ["V", "D", "I", "W", "E", "F"];
const BUFFERS = ["main", "system", "crash", "events", "all"];

export function sq(s) {
	return `'${String(s).replaceAll("'", `'\\''`)}'`;
}

const FIND_INIT = `IPID=$(ps -o pid,args | awk '$2 == "/system/bin/init" && $3 == "second_stage" {print $1; exit}')`;

export const PRINT_INIT_PID = `${FIND_INIT}; echo "$IPID"`;

export const CLASSPATH_FILE = "/android/data/system/environ/classpath";

// lock_settings verify without --old refuses a user that has a PIN, pattern or password with this
// message (its exit code, 255, also covers errors); that user stays RUNNING_LOCKED until a person
// types the credential at the lock screen.
const HAS_CREDENTIAL = "User has a lock credential";

export function userReady(cmd) {
	return `{ U=$(${cmd} activity get-started-user-state 0 2> /dev/null); [ "$U" = RUNNING_UNLOCKED ] || { [ "$U" = RUNNING_LOCKED ] && case "$(${cmd} lock_settings verify --user 0 2>&1)" in *"${HAS_CREDENTIAL}"*) ;; *) false ;; esac; }; }`;
}

export function classpathEnv(file) {
	const f = sq(file);
	return `$([ -f ${f} ] && [ ! -L ${f} ] && awk '$1 == "export" && NF == 3 && $2 ~ "^[A-Z0-9_]*(CLASSPATH|_JARS)$" && $3 ~ "^[A-Za-z0-9_.+:/-]+$" {print $2 "=" $3}' ${f} 2>/dev/null)`;
}

export const ANDROID_ENV = [
	"PATH=/product/bin:/apex/com.android.runtime/bin:/apex/com.android.art/bin:/system_ext/bin:/system/bin:/system/xbin:/odm/bin:/vendor/bin:/vendor/xbin",
	"ANDROID_ROOT=/system",
	"ANDROID_DATA=/data",
	"ANDROID_STORAGE=/storage",
	"ANDROID_ART_ROOT=/apex/com.android.art",
	"ANDROID_I18N_ROOT=/apex/com.android.i18n",
	"ANDROID_TZDATA_ROOT=/apex/com.android.tzdata",
	"ANDROID_ASSETS=/system/app",
	"ANDROID_BOOTLOGO=1",
	"EXTERNAL_STORAGE=/sdcard",
	"ASEC_MOUNTPOINT=/mnt/asec",
	"HOME=/data/local/tmp",
	"TMPDIR=/data/local/tmp",
	classpathEnv(CLASSPATH_FILE),
].join(" ");

export function inAndroid(cmd, { timeoutS, maxBytes, initPid = undefined }) {
	return [
		initPid === undefined ? FIND_INIT : `IPID=${sq(initPid)}`,
		`if [ -z "$IPID" ]; then echo ${NOINIT_MARK} >&2; exit ${EXIT_NOINIT}; fi`,
		`NS=$(command -v nsenter)`,
		`D=$(mktemp -d) || exit 1`,
		`trap 'rm -rf "$D"' EXIT`,
		`mkfifo "$D/o" "$D/e" || exit 1`,
		`tail -c ${maxBytes + 1} < "$D/o" &`,
		`TO=$!`,
		`tail -c ${maxBytes + 1} < "$D/e" >&2 &`,
		`TE=$!`,
		`setsid sh -c 'env -i "$@"; echo $? > "$0"' "$D/rc" ${ANDROID_ENV} "$NS" -t "$IPID" -m -p -u -r -w /system/bin/sh -c ${sq(cmd)} > "$D/o" 2> "$D/e" &`,
		`PG=$!`,
		`( exec < /dev/null > /dev/null 2>&1; sleep ${timeoutS}; : > "$D/fired"; kill -TERM -"$PG"; sleep ${KILL_GRACE_S}; kill -KILL -"$PG" ) &`,
		`W=$!`,
		`wait "$PG"`,
		`kill "$W" 2> /dev/null`,
		`kill -KILL -"$PG" 2> /dev/null`,
		`wait "$TO" "$TE"`,
		`[ -e "$D/fired" ] && echo ${TIMEOUT_MARK} >&2`,
		`[ -s "$D/rc" ] && exit "$(cat "$D/rc")"`,
		`[ -e "$D/fired" ] && exit 124`,
		`exit 137`,
	].join("\n");
}

const lastLine = (text) => text.trimEnd().split("\n").at(-1);

export function classifyExit({ exitCode, stderr }) {
	if (exitCode === EXIT_NOINIT && stderr.includes(NOINIT_MARK)) return "noinit";
	if (lastLine(stderr) === TIMEOUT_MARK) return "timeout";
	return null;
}

export function stripMarks(stderr) {
	return stderr
		.split("\n")
		.filter((line) => line !== NOINIT_MARK && line !== TIMEOUT_MARK)
		.join("\n");
}

export function capOutput(text, maxBytes) {
	const bytes = new TextEncoder().encode(text);
	if (bytes.length <= maxBytes) return { text, truncated: false };
	let start = bytes.length - maxBytes;
	while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
	return { text: new TextDecoder().decode(bytes.subarray(start)), truncated: true };
}

export function checkPkg(pkg) {
	if (!PKG.test(pkg)) throw new AgentError("BAD_ARGS", `"${pkg}" is not a package name`);
}

export function logcatCmd(o) {
	const { lines = 200, buffer, tags, level, pkg, since, clear } = o;
	if (clear) return "logcat -c";
	if (level !== undefined && !LEVELS.includes(level)) throw new AgentError("BAD_ARGS", `level must be one of: ${LEVELS.join(", ")}`);
	if (buffer !== undefined && !BUFFERS.includes(buffer)) throw new AgentError("BAD_ARGS", `buffer must be one of: ${BUFFERS.join(", ")}`);
	const filters = tags?.length ? [...tags.map((tag) => `${sq(tag)}:${level ?? "V"}`), sq("*:S")] : level ? [sq(`*:${level}`)] : [];
	const tailAfterFilter = !since && filters.length > 0;
	const parts = ["logcat -d -v threadtime"];
	if (buffer) parts.push(`-b ${sq(buffer)}`);
	if (since) parts.push(`-T ${sq(since)}`);
	else if (!tailAfterFilter) parts.push(`-t ${Math.trunc(lines)}`);
	if (pkg !== undefined) {
		checkPkg(pkg);
		parts.push(`--pid=$(pidof ${sq(pkg)})`);
	}
	parts.push(...filters);
	if (tailAfterFilter) parts.push(`| tail -n ${Math.trunc(lines)}`);
	return parts.join(" ");
}

export function crashesCmd(o) {
	const { pkg, since } = o;
	const crash = ["logcat -d -b crash -v threadtime"];
	if (since) crash.push(`-T ${sq(since)}`);
	if (pkg !== undefined) {
		checkPkg(pkg);
		crash.push(`| grep -F -e ${sq(pkg)}`);
	}
	return [
		"echo '=== crash'",
		crash.join(" "),
		"echo '=== anr'",
		"ls -l /data/anr 2> /dev/null",
		"echo '=== tombstones'",
		"ls -l /data/tombstones 2> /dev/null",
	].join("; ");
}

const SECTION = /^=== (crash|anr|tombstones)$/;

export function parseCrashes(out) {
	const found = { crash: [], anr: [], tombstones: [] };
	let section = null;
	for (const line of out.split("\n")) {
		const head = SECTION.exec(line);
		if (head) section = head[1];
		else if (section && line.trim() && !/^total \d+$/.test(line) && !line.startsWith("--------- beginning of")) {
			found[section].push(line);
		}
	}
	return found;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeXml(s) {
	return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e) => {
		if (e[0] !== "#") return ENTITIES[e];
		return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
	});
}

const NODE_TAG = /<(\/?)node\b((?:\s+[\w:-]+\s*=\s*"[^"]*")*)\s*(\/?)>/g;
const ATTR = /([\w:-]+)\s*=\s*"([^"]*)"/g;
const BOUNDS = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/;

export function parseUiDump(xml, { interactiveOnly = true, maxNodes = 300 } = {}) {
	const nodes = [];
	let depth = 0;
	let truncated = false;
	for (const [, closing, attrText, selfClosing] of xml.matchAll(NODE_TAG)) {
		if (closing) {
			depth = Math.max(0, depth - 1);
			continue;
		}
		const a = {};
		for (const [, name, value] of attrText.matchAll(ATTR)) a[name] = decodeXml(value);
		const b = BOUNDS.exec(a.bounds ?? "");
		const node = {
			text: a.text ?? "",
			id: a["resource-id"] ?? "",
			desc: a["content-desc"] ?? "",
			cls: a.class ?? "",
			bounds: /** @type {[number, number, number, number]} */ (b ? [+b[1], +b[2], +b[3], +b[4]] : [0, 0, 0, 0]),
			clickable: a.clickable === "true",
			depth,
		};
		if (!selfClosing) depth++;
		const interactive = ["clickable", "long-clickable", "scrollable", "checkable"].some((k) => a[k] === "true");
		if (interactiveOnly && !interactive && !node.text && !node.desc) continue;
		if (nodes.length >= maxNodes) {
			truncated = true;
			continue;
		}
		nodes.push(node);
	}
	return { nodes, truncated };
}

function packagePaths(list) {
	const paths = new Map();
	for (const line of list.split("\n")) {
		const m = /^package:(.+)=([^=]+)$/.exec(line.trim());
		if (m) paths.set(m[2], m[1]);
	}
	return paths;
}

export function changedPackage(before, after) {
	const old = packagePaths(before);
	const changed = [...packagePaths(after)].filter(([pkg, path]) => old.get(pkg) !== path).map(([pkg]) => pkg);
	return changed.length === 1 ? changed[0] : null;
}
