// SPDX-License-Identifier: MIT

const MAIN_BUTTON = 0, RIGHT_BUTTON = 2;
const HELD_MAIN_BUTTON = 1;

/**
 * The page's screen as Android's touchscreen: one finger, the first pointer
 * pressed with the main button, until that button is let go; the right button
 * is Back while no finger is held.
 * @param {{ moveTo(x: number, y: number): void, finger(down: boolean): void, back(): void }} device
 */
export function createTouchScreen(device) {
	let fingerId = null;
	const release = () => {
		fingerId = null;
		device.finger(false);
	};
	return {
		/** Whether the press took the finger (the page then captures its pointer). */
		down({ id, button, x, y }) {
			if (fingerId !== null) return false;
			if (button === RIGHT_BUTTON) {
				device.back();
				return false;
			}
			if (button !== MAIN_BUTTON) return false;
			fingerId = id;
			device.moveTo(x, y);
			device.finger(true);
			return true;
		},
		move({ id, buttons, x, y }) {
			if (id !== fingerId) return;
			device.moveTo(x, y);
			if (!(buttons & HELD_MAIN_BUTTON)) release();
		},
		up({ id, x, y }) {
			if (id !== fingerId) return;
			device.moveTo(x, y);
			release();
		},
		/** The finger leaves where it is (`id`: only if it is that pointer's). */
		lift(id = fingerId) {
			if (fingerId !== null && id === fingerId) release();
		},
	};
}
