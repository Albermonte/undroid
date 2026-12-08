// SPDX-License-Identifier: MIT
export function watchRelayNotice(notice) {
	let shown = false;
	notice.querySelector("button").onclick = () => { notice.hidden = true; };
	return (line) => {
		if (shown || !/^\[net\] tcp (?:connect )?[\d.]+:\d+: wisp: close reason 0xcf$/.test(line)) return;
		shown = true;
		notice.hidden = false;
	};
}
