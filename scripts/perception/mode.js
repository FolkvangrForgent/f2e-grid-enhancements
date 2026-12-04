// The 3D Perception setting (general.visualization.realistic-perception): with it on and the WebAssembly loaded, light,
// darkness, vision and sound areas are drawn from barriers in 3D and Define Barrier behaviors stay with this module; off,
// core draws them and the barriers are handed to core (region/barrier/core-handoff.js). The raycast's own checks (movement,
// detection, audibility, light tests) only need the WebAssembly, whatever the setting.

import * as loaders from '../crate/loader.js';
import * as settings from '../foundry/setting.js';

const SETTING_KEY = 'general.visualization.realistic-perception';

export function register() {
	settings.register(
		SETTING_KEY,
		new foundry.data.fields.BooleanField({
			required: true,
			persisted: true,
			nullable: false,
			initial: true
		})
	);
	// what reads the setting checks it when it runs, so making the sources again is enough to switch it on or off
	settings.listen(SETTING_KEY, reinitializeSources);
}

export const isOn = () => settings.get(SETTING_KEY);

// The setting on, and the WebAssembly there to draw with.
export const isActive = () => isOn() && loaders.isWasmReady();

export const onChange = listener => settings.listen(SETTING_KEY, listener);

// Every vision, light and sound source made again (core merges the requests of a frame). Before the canvas exists (the
// WebAssembly can load first) there is nothing to make again.
export function reinitializeSources() {
	if (globalThis.canvas?.ready) {
		canvas.perception.update({initializeVision: true, initializeLighting: true, initializeSounds: true});
	}
}
