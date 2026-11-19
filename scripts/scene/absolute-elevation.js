// Core shows and takes elevations relative to the viewed level's base (its bottom). On a scene with the Absolute Elevations
// option, those display and input methods see a base of 0, so elevations read as stored. Each reads the base synchronously,
// before any await, so the base is back before anything else runs. Placement defaults and pasting keep core's relative behavior.
import * as patch from '../foundry/patch.js';
import {addLevelsTabCheckbox} from './levels-tab.js';

const ABSOLUTE_ELEVATION_FLAG = 'absolute-elevation';

const DISPLAY_AND_INPUT_METHODS = [
	'foundry.applications.hud.BasePlaceableHUD.prototype._prepareContext',
	'foundry.applications.hud.BasePlaceableHUD.prototype._onSubmitElevation',
	'foundry.applications.hud.TokenHUD.prototype._onSubmitElevation',
	'foundry.canvas.placeables.Token.prototype._getTooltipText',
	'foundry.canvas.placeables.AmbientLight.prototype._getTooltipText',
	'foundry.canvas.placeables.AmbientSound.prototype._getTooltipText',
	'foundry.canvas.placeables.Note.prototype._refreshElevation',
	'foundry.canvas.placeables.tokens.TokenRuler.prototype._getWaypointLabelContext'
];

export function install() {
	Hooks.once('init', () => {
		for (const method of DISPLAY_AND_INPUT_METHODS) patch.add(method, (wrapped, self, ...args) => withLevelBaseAtZero(() => wrapped(...args)));
	});
	Hooks.on('renderSceneConfig', (sheet, element) => addLevelsTabCheckbox(sheet, element, ABSOLUTE_ELEVATION_FLAG));
	Hooks.on('updateScene', redrawOnAbsoluteElevationToggle);
}

function withLevelBaseAtZero(runWrapped) {
	const elevation = canvas?.level?.elevation;
	if (!elevation || elevation.base === 0 || !canvas.scene?.getFlag('f2e-grid-enhancements', ABSOLUTE_ELEVATION_FLAG)) return runWrapped();
	const relativeBase = elevation.base;
	elevation.base = 0;
	try {
		return runWrapped();
	} finally {
		elevation.base = relativeBase;
	}
}

// Tooltips, labels and HUDs are drawn again with the new base.
function redrawOnAbsoluteElevationToggle(scene, changes) {
	const isToggled = foundry.utils.hasProperty(changes, `flags.f2e-grid-enhancements.${ABSOLUTE_ELEVATION_FLAG}`);
	if (isToggled && canvas?.ready && scene === canvas.scene) canvas.draw();
}
