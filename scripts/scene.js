import * as constants from './constants.js';
import * as levelDocuments from './documents/levels.js';
import * as patches from './foundry/patch.js';
import * as settings from './foundry/setting.js';

export function install() {
	Hooks.once('init', registerNewSceneSettings);
	Hooks.on('preCreateScene', applySceneDefaults);

	Hooks.once('init', patchDisplayAndInputMethods);
	Hooks.on('renderSceneConfig', (sheet, element) => addLevelsTabCheckbox(sheet, element, 'absolute-elevation'));
	// after core's Token Vision
	Hooks.on('renderSceneConfig', (sheet, element) => addTabCheckbox(sheet, element, 'visibility', 'vision-grid-distance', tab => tab.querySelector('[name="tokenVision"]')?.closest('.form-group')));
	Hooks.on('updateScene', redrawOnAbsoluteElevationToggle);

	Hooks.on('renderSceneConfig', addAutoChangeLevelOption);
	Hooks.on('moveToken', changeLevelByElevation);
}

// A checkbox for a scene flag at the top of the scene config's Levels tab, which is drawn again whenever the levels change.
// Null when the tab is not there or already has it.
function addLevelsTabCheckbox(sheet, element, flag) {
	return addTabCheckbox(sheet, element, 'levels', flag, tab => tab.querySelector('fieldset'));
}

// A checkbox for a scene flag in the scene config's tab, after what `anchorOf` finds in it (nothing: at the top). Null when the
// tab is not there or already has it.
function addTabCheckbox(sheet, element, tabId, flag, anchorOf) {
	const tab = element.querySelector(`.tab[data-tab="${tabId}"]`);
	const name = `flags.f2e-grid-enhancements.${flag}`;
	if (!tab || tab.querySelector(`[name="${name}"]`)) {
		return null;
	}
	const field = new foundry.data.fields.BooleanField({
		label: `f2e-grid-enhancements.general.scene.${flag}`,
		hint: `f2e-grid-enhancements.general.scene.${flag}-hint`
	});
	const group = field.toFormGroup({localize: true}, {name, value: !!sheet.document.getFlag(constants.MODULE_ID, flag)});
	const anchor = anchorOf(tab);
	if (anchor) {
		anchor.after(group);
	} else {
		tab.prepend(group);
	}
	return group;
}

// New scene defaults

function registerNewSceneSettings() {
	settings.register(
		'general.scene.grid-type',
		new foundry.data.fields.NumberField({
			required: true,
			persisted: true,
			nullable: false,
			initial: CONST.GRID_TYPES.SQUARE,
			integer: true,
			choices: {
				[CONST.GRID_TYPES.GRIDLESS]: 'SCENE.GridGridless',
				[CONST.GRID_TYPES.SQUARE]: 'SCENE.GridSquare',
				[CONST.GRID_TYPES.HEXODDR]: 'SCENE.GridHexOddR',
				[CONST.GRID_TYPES.HEXEVENR]: 'SCENE.GridHexEvenR',
				[CONST.GRID_TYPES.HEXODDQ]: 'SCENE.GridHexOddQ',
				[CONST.GRID_TYPES.HEXEVENQ]: 'SCENE.GridHexEvenQ'
			}
		}),
		{hint: ''}
	);
	settings.register(
		'general.scene.level-name',
		new foundry.data.fields.StringField({
			required: true,
			persisted: true,
			nullable: true,
			initial: null
		}),
		{hint: '', placeholder: () => game.i18n.localize(foundry.documents.Level.metadata.label)}
	);
	settings.register(
		'general.scene.level-top-elevation',
		new foundry.data.fields.ExtendedNumberField({
			required: true,
			persisted: true,
			nullable: true,
			initial: null,
			integer: false,
			extension: Infinity
		}),
		{hint: ''}
	);
	settings.register(
		'general.scene.level-bottom-elevation',
		new foundry.data.fields.ExtendedNumberField({
			required: true,
			persisted: true,
			nullable: true,
			initial: 0,
			integer: false,
			extension: -Infinity
		}),
		{hint: ''}
	);
}

function applySceneDefaults(scene, data, options, userId) {
	if (game.user.id !== userId) {
		return;
	}
	const updates = {};
	if (data.grid?.type === undefined) {
		updates['grid.type'] = settings.get('general.scene.grid-type');
	}
	if (!data.levels?.length) {
		const elevation = {
			bottom: settings.get('general.scene.level-bottom-elevation'),
			top: settings.get('general.scene.level-top-elevation')
		};
		const existingLevels = scene.toObject().levels ?? [];
		const name = settings.get('general.scene.level-name') || null;
		if (existingLevels.length) {
			updates.levels = existingLevels.map((level, index) => (index === 0 ? {...level, name: name ?? level.name, elevation: {...level.elevation, ...elevation}} : level));
		} else {
			updates.levels = [
				{
					_id: foundry.utils.randomID(),
					name: name ?? foundry.documents.Level.defaultName({parent: scene}),
					elevation
				}
			];
		}
	}
	if (!foundry.utils.isEmpty(updates)) {
		scene.updateSource(updates);
	}
}

// Absolute Elevations
// Core shows and takes elevations relative to the viewed level's base (its bottom). On a scene with the Absolute Elevations
// option, those display and input methods see a base of 0, so elevations read as stored. Each reads the base synchronously,
// before any await, so the base is back before anything else runs. Placement defaults and pasting keep core's relative behavior.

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

function patchDisplayAndInputMethods() {
	for (const method of DISPLAY_AND_INPUT_METHODS) {
		patches.add(method, (wrapped, self, ...args) => withLevelBaseAtZero(() => wrapped(...args)));
	}
}

function withLevelBaseAtZero(runWrapped) {
	const elevation = canvas?.level?.elevation;
	if (!elevation || elevation.base === 0 || !canvas.scene?.getFlag(constants.MODULE_ID, 'absolute-elevation')) {
		return runWrapped();
	}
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
	const isToggled = foundry.utils.hasProperty(changes, 'flags.f2e-grid-enhancements.absolute-elevation');
	if (isToggled && canvas?.ready && scene === canvas.scene) {
		canvas.draw();
	}
}

// Change Levels by Elevation
// When a movement of a token on such a scene ends at an elevation on another of its levels, the token is moved to that level,
// as a Change Level region moves it. Only while the scene's levels stack one on the next (documents/levels.js
// sequentialLevels), so every elevation has one level.

// Greyed out, label and hint too, while the levels do not stack (its hint says what it needs); left as saved, since a disabled
// input is not submitted.
function addAutoChangeLevelOption(sheet, element) {
	const group = addLevelsTabCheckbox(sheet, element, 'auto-change-level');
	const checkbox = group?.querySelector('input');
	if (!checkbox || levelDocuments.sequentialLevels(sheet.document)) {
		return;
	}
	checkbox.disabled = true;
	group.style.opacity = '0.5';
}

// By the user who moved the token, once its movement is over and its animation done.
// The hook's movement has no state since 14.371; it is stopped when constrained and completed with nothing pending, as core
// decides it.
const isMovementFinished = movement => movement.constrained || movement.pending.waypoints.length === 0;

async function changeLevelByElevation(token, movement, operation, user) {
	if (!user.isSelf || !isMovementFinished(movement)) {
		return;
	}
	const scene = token.parent;
	if (!scene?.getFlag(constants.MODULE_ID, 'auto-change-level')) {
		return;
	}
	const levels = levelDocuments.sequentialLevels(scene);
	if (!levels) {
		return;
	}
	if (token.rendered && token.object.movementAnimationPromise) {
		await game.raceWithWindowHidden(token.object.movementAnimationPromise);
	}
	// unless it moved on meanwhile
	if (token.movement.id !== movement.id) {
		return;
	}
	const level = levelDocuments.stackedLevelAtElevation(levels, token._source.elevation);
	const originLevelId = token._source.level;
	if (!level || level.id === originLevelId) {
		return;
	}
	// a displacement: no movement cost, and no Change Level region asks again
	await token.move({level: level.id, action: 'displace'});
	// the GM's view follows the token, as for a Change Level region
	if (game.user.isGM && scene.isView && canvas.level?.id === originLevelId) {
		await scene.view({level: level.id, controlledTokens: [token.id]});
	}
}
