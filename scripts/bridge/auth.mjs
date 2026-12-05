// SPDX-License-Identifier: MIT
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const MAX_WRONG = 5;
const LOCK_MS = 30_000;

const hash = (token) => createHash("sha256").update(token).digest("hex");
const newCode = () => String(randomInt(0, 100_000_000)).padStart(8, "0");
const sameText = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Pairing codes and the tokens they buy. A token is bound to the exact origin
 * it was paired from; only its SHA-256 is kept, in `statePath` (0600).
 * @param {{ statePath: string, origins: string[], onCode?: (code: string) => void, now?: () => number }} opts
 */
export function createAuth({ statePath, origins, onCode = () => {}, now = Date.now }) {
	const allowed = new Set(origins);
	/** @type {{ hash: string, origin: string, created: string }[]} */
	let tokens = [];
	try {
		tokens = JSON.parse(readFileSync(statePath, "utf8")).tokens ?? [];
	} catch {}
	let code = newCode();
	let wrong = 0;
	let lockedUntil = 0;

	const save = () => {
		mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 });
		const tmp = `${statePath}.${process.pid}.tmp`;
		writeFileSync(tmp, JSON.stringify({ tokens }, null, 1), { mode: 0o600 });
		renameSync(tmp, statePath);
	};
	const rotate = () => {
		code = newCode();
		wrong = 0;
		onCode(display());
	};
	const display = () => `${code.slice(0, 4)}-${code.slice(4)}`;

	return {
		originAllowed: (origin) => allowed.has(origin),
		code: display,
		pair(origin, given) {
			if (!allowed.has(origin)) return { ok: false, reason: "code" };
			if (now() < lockedUntil) return { ok: false, reason: "locked" };
			if (!sameText(String(given).replace(/\D/g, ""), code)) {
				if (++wrong < MAX_WRONG) return { ok: false, reason: "code" };
				lockedUntil = now() + LOCK_MS;
				rotate();
				return { ok: false, reason: "locked" };
			}
			const token = randomBytes(32).toString("base64url");
			tokens.push({ hash: hash(token), origin, created: new Date(now()).toISOString() });
			save();
			rotate();
			return { ok: true, token };
		},
		check(origin, token) {
			if (typeof token !== "string" || !token) return false;
			const h = hash(token);
			return tokens.some((t) => t.origin === origin && sameText(t.hash, h));
		},
		revoke(token) {
			const h = hash(String(token));
			tokens = tokens.filter((t) => t.hash !== h);
			save();
		},
		revokeAll() {
			tokens = [];
			save();
		},
	};
}
