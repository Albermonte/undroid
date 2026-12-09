// SPDX-License-Identifier: MIT

export const KEY_CAPSLOCK = 58;

/**
 * The page's keys as Android's keyboard. Android's Caps Lock follows the
 * computer's lock state, not the Caps Lock key: Chrome on macOS sends only a
 * keydown when the lock turns on and only a keyup when it turns off, while
 * Android toggles its lock on every press. Android's lock starts off each
 * time Android opens its keyboard.
 */
export function createKeyboard() {
	let androidCaps = false;
	return {
		/**
		 * Sends one key event of the page to Android.
		 * @param {{ key(code: number, down: boolean): boolean }} input unkernel's evdev: false when Android has its keyboard closed
		 * @param {number} code Linux key code
		 * @param {boolean} down
		 * @param {boolean} capsLockOn the computer's lock state with this event
		 */
		send(input, code, down, capsLockOn) {
			if (capsLockOn !== androidCaps && input.key(KEY_CAPSLOCK, true)) {
				input.key(KEY_CAPSLOCK, false);
				androidCaps = capsLockOn;
			}
			if (code !== KEY_CAPSLOCK) input.key(code, down);
		},
		/**
		 * unkernel's onInput: which input devices Android has open.
		 * @param {{ keyboard: boolean }} state
		 */
		onInput({ keyboard }) {
			if (!keyboard) androidCaps = false;
		},
	};
}
