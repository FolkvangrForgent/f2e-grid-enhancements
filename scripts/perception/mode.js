// The perception settings. Enhanced Perception Mode, a checkbox and a choice: unchecked, core's flat sweep draws sources, barriers handed to it
// (region/barrier/core-handoff.js); checked, it is 3D (with the WebAssembly loaded), drawing them from barriers
// in 3D, or 2D, core's sweep with the walls and barrier sides at the source's elevation on its level and the levels it sees
// (raycast-polygon.js). Enhanced Perception Shape: ranges are a sphere or core's cylinder, for what tokens detect and for what is drawn
// in 3D. What is detected, lit and heard is decided by the raycast (wall elevations, levels and barriers), whatever is drawn.

import * as loaders from '../crate/loader.js';
import * as settings from '../foundry/setting.js';
import * as shapeValidity from './shape-validity.js';

const ENHANCED_KEY = 'general.visualization.enhanced-perception';
const MODE_KEY = 'general.visualization.perception-mode';
const PERCEPTION_SHAPE_KEY = 'general.visualization.perception-shape';

const choicesOf = (key, values) => Object.fromEntries(values.map(value => [value, `f2e-grid-enhancements.setting.${key}.${value}`]));

export function register() {
	settings.register(
		ENHANCED_KEY,
		new foundry.data.fields.BooleanField({
			required: true,
			persisted: true,
			nullable: false,
			initial: true
		}),
		{hint: ''}
	);
	settings.register(
		MODE_KEY,
		new foundry.data.fields.StringField({
			required: true,
			persisted: true,
			nullable: false,
			initial: '3d',
			choices: choicesOf(MODE_KEY, ['2d', '3d'])
		}),
		{hint: ''}
	);
	settings.register(
		PERCEPTION_SHAPE_KEY,
		new foundry.data.fields.StringField({
			required: true,
			persisted: true,
			nullable: false,
			initial: 'sphere',
			choices: choicesOf(PERCEPTION_SHAPE_KEY, ['sphere', 'cylinder'])
		})
	);
	// what reads the settings checks them when it runs, so making the sources again is enough to switch them
	settings.listen(ENHANCED_KEY, reinitializeEverySource);
	settings.listen(MODE_KEY, reinitializeEverySource);
	Hooks.on('renderSettingsConfig', disableModeWhileOff);
	settings.listen(PERCEPTION_SHAPE_KEY, reinitializeEverySource);
}

// Enhanced Perception Mode's choice beside its checkbox, greyed out while it is unchecked (a disabled field is not submitted, so it keeps
// its value).
function disableModeWhileOff(_app, element) {
	const checkbox = element.querySelector(`[name="f2e-grid-enhancements.${ENHANCED_KEY}"]`);
	const select = element.querySelector(`[name="f2e-grid-enhancements.${MODE_KEY}"]`);
	if (!checkbox || !select) {
		return;
	}
	const checkboxGroup = checkbox.closest('.form-group');
	const selectGroup = select.closest('.form-group');
	if (checkboxGroup && selectGroup && checkboxGroup !== selectGroup) {
		checkbox.after(select);
		selectGroup.remove();
	}
	const update = () => {
		select.disabled = !checkbox.checked;
	};
	checkbox.addEventListener('change', update);
	update();
}

const modeIf = value => settings.get(ENHANCED_KEY) && settings.get(MODE_KEY) === value;

// Drawn from barriers in 3D.
export const isOn = () => modeIf('3d');

// The setting on, and the WebAssembly loaded (which, failing, it never is this session).
export const isActive = () => isOn() && loaders.isWasmReady();

// Barriers handed to core's flat sweep.
export const isHandedToCore = () => !isOn();

// Core's flat sweep with the walls and barrier sides at the source's elevation, from the levels it sees too.
export const is2d = () => modeIf('2d');

export const isSpherical = () => settings.get(PERCEPTION_SHAPE_KEY) === 'sphere';

export function onChange(listener) {
	settings.listen(ENHANCED_KEY, listener);
	settings.listen(MODE_KEY, listener);
}

// Core merges a frame's requests.
export function reinitializeSources() {
	shapeValidity.markEverythingChanged();
}

// Sounds too, whose shapes depend on the raycast (sound.js).
function reinitializeEverySource() {
	reinitializeSources();
	if (globalThis.canvas?.ready) {
		canvas.perception.update({initializeLighting: true, initializeVision: true, initializeSounds: true});
	}
}
