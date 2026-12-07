// Two settings menu buttons, for this scene or every scene, converting only what has an exact equivalent; what has none is
// left as it is and listed with why.
// - Convert to Module: each of core's Define Surface behaviors becomes this module's (Define Barrier for what it restricts,
//   at its placement without sides; Define Occlusion, Define Exposure and Define Culling for the rest), of the types chosen,
//   each keeping its placement and whether it is disabled; the surface is deleted.
// - Convert from Module: this module's region behaviors become core's (tops and bottoms Define Surface behaviors, one per
//   placement and disabled state on each region; sides walls on the region's levels) and are deleted, and walls' heights
//   become the levels they cover.

import * as constants from '../constants.js';
import * as barrierDocuments from '../documents/barriers.js';
import * as surfaceFeatures from '../documents/surface-features.js';
import * as wallDocuments from '../documents/wall.js';
import * as coreHandoff from './barrier/core-handoff.js';

const TO_KEY = 'general.scene.convert-to-module';
const FROM_KEY = 'general.scene.convert-from-module';
const textKey = (menuKey, name) => `f2e-grid-enhancements.setting.${menuKey}.${name}`;
const COMMON_KEY = 'f2e-grid-enhancements.setting.general.scene.convert';
const commonText = (name, data) => (data ? game.i18n.format(`${COMMON_KEY}.${name}`, data) : game.i18n.localize(`${COMMON_KEY}.${name}`));

const FEATURE_TYPES = {occlusion: surfaceFeatures.OCCLUSION_BEHAVIOR_TYPE, exposure: surfaceFeatures.EXPOSURE_BEHAVIOR_TYPE, culling: surfaceFeatures.CULLING_BEHAVIOR_TYPE};
const SENSES = ['light', 'sight', 'sound'];
const typeLabel = type => game.i18n.localize(CONFIG.RegionBehavior.typeLabels[type]);
const WALL_FLAGS = ['top-enabled', 'top-elevation', 'bottom-enabled', 'bottom-elevation'];

const isDefineSurface = behavior => behavior.type === 'defineSurface';
const isModuleBehavior = behavior => barrierDocuments.isDefineBarrier(behavior) || surfaceFeatures.isSurfaceFeatureBehavior(behavior);
const hasWallHeight = wall => wallDocuments.wallElevationOverride(wall, 'top') !== null || wallDocuments.wallElevationOverride(wall, 'bottom') !== null;

const levelRange = level => ({bottom: level.elevation.bottom ?? -Infinity, top: level.elevation.top ?? Infinity});

// Of the levels, those a height covers whole, or null when it covers only part of one: core's walls and region sides have
// no height, so they block a level's whole height or not at all.
function levelsCoveredWhole(levels, heightOn) {
	const covered = [];
	for (const level of levels) {
		const {bottom, top} = levelRange(level);
		const height = heightOn(level);
		if (height.bottom <= bottom && height.top >= top) {
			covered.push(level);
		} else if (height.top > bottom && height.bottom < top) {
			return null;
		}
	}
	return covered;
}

// To Module

// The types a Define Surface needs, with the new behaviors' data.
function replacementsOf(surface) {
	const {placement, light, move, sight, sound} = surface.system;
	const bottom = placement !== 'top';
	const top = placement !== 'bottom';
	const replacements = [];
	if (light || move || sight || sound) {
		const {NONE, NORMAL} = CONST.EDGE_SENSE_TYPES;
		const sense = restricts => (restricts ? NORMAL : NONE);
		replacements.push({
			type: barrierDocuments.BARRIER_BEHAVIOR_TYPE,
			name: typeLabel(barrierDocuments.BARRIER_BEHAVIOR_TYPE),
			disabled: surface.disabled,
			system: {
				bottom,
				top,
				sides: false,
				light: sense(light),
				move: move ? CONST.WALL_MOVEMENT_TYPES.NORMAL : CONST.WALL_MOVEMENT_TYPES.NONE,
				sight: sense(sight),
				sound: sense(sound),
				direction: 'both'
			}
		});
	}
	for (const [feature, type] of Object.entries(FEATURE_TYPES)) {
		if (surface.system[feature]) {
			replacements.push({type, name: typeLabel(type), disabled: surface.disabled, system: {bottom, top}});
		}
	}
	return replacements;
}

const TO_OPTIONS = [barrierDocuments.BARRIER_BEHAVIOR_TYPE, ...Object.values(FEATURE_TYPES)].map(type => ({name: type.split('.').pop(), type}));

async function convertToModule(scene, options) {
	let converted = 0;
	const skipped = [];
	for (const region of scene.regions) {
		const replacements = [];
		const replaced = [];
		for (const surface of region.behaviors.filter(isDefineSurface)) {
			const ownReplacements = replacementsOf(surface);
			const off = TO_OPTIONS.filter(({name, type}) => !options[name] && ownReplacements.some(replacement => replacement.type === type));
			if (off.length) {
				skipped.push({scene, region, name: surface.name, reason: commonText('reason.off', {types: off.map(({type}) => typeLabel(type)).join(', ')})});
				continue;
			}
			replacements.push(...ownReplacements);
			replaced.push(surface.id);
		}
		if (replacements.length) {
			await region.createEmbeddedDocuments('RegionBehavior', replacements);
		}
		if (replaced.length) {
			await region.deleteEmbeddedDocuments('RegionBehavior', replaced);
		}
		converted += replaced.length;
	}
	return {converted, skipped};
}

// From Module

// What a module behavior becomes in core: its tops and bottoms as Define Surface fields (or null), its sides as walls (or
// null), or the reason it cannot.
function coreEquivalentOf(behavior, region, options) {
	const isBarrier = barrierDocuments.isDefineBarrier(behavior);
	const {bottom, top} = behavior.system;
	const isFlat = region.elevation.bottom === region.elevation.top;
	const roofed = !!barrierDocuments.roofBehavior(region);
	// a roofed region's sides are its gable ends, part of the roof
	const sides = isBarrier && behavior.system.sides && !isFlat && !roofed;
	if (!bottom && !top && !sides) {
		return {reason: 'placement'};
	}
	if (top && roofed) {
		return {reason: 'roof'};
	}
	let fields = null;
	if (bottom || top) {
		if (!options.surfaces) {
			return {reason: 'surfaces-off'};
		}
		if (isBarrier) {
			const {direction, threshold, move} = behavior.system;
			const {NONE, NORMAL} = CONST.EDGE_SENSE_TYPES;
			if (direction !== 'both') {
				return {reason: 'direction'};
			}
			if (threshold.light || threshold.sight || threshold.sound) {
				return {reason: 'threshold'};
			}
			if (SENSES.some(sense => ![NONE, NORMAL].includes(behavior.system[sense])) || ![CONST.WALL_MOVEMENT_TYPES.NONE, CONST.WALL_MOVEMENT_TYPES.NORMAL].includes(move)) {
				return {reason: 'sense'};
			}
			fields = {light: behavior.system.light === NORMAL, sight: behavior.system.sight === NORMAL, sound: behavior.system.sound === NORMAL, move: move === CONST.WALL_MOVEMENT_TYPES.NORMAL};
		} else {
			fields = {[Object.entries(FEATURE_TYPES).find(([, type]) => type === behavior.type)[0]]: true};
		}
	}
	let walls = null;
	if (sides) {
		const blocks = SENSES.some(sense => behavior.system[sense]) || behavior.system.move;
		walls = blocks ? wallsOfSides(behavior, region, options) : [];
		if (typeof walls === 'string') {
			return {reason: walls};
		}
	}
	return {placement: placementOf(behavior.system), fields, walls};
}

// The walls a barrier's sides become, or the reason they cannot.
function wallsOfSides(behavior, region, options) {
	if (!options.walls) {
		return 'walls-off';
	}
	// a wall cannot be turned off
	if (behavior.disabled) {
		return 'disabled-sides';
	}
	const scene = region.parent;
	const levels = scene.levels.filter(level => region.includedInLevel(level));
	if (!levels.length) {
		return 'no-levels';
	}
	const height = {bottom: region.elevation.bottom ?? -Infinity, top: region.elevation.top ?? Infinity};
	const covered = levelsCoveredWhole(levels, () => height);
	if (covered?.length !== levels.length) {
		return 'region-height';
	}
	const {light, move, sight, sound, direction, threshold} = behavior.system;
	const walls = [];
	for (const side of coreHandoff.barrierSides(region, direction)) {
		const c = [side.a.x, side.a.y, side.b.x, side.b.y].map(Math.round);
		if (c[0] === c[2] && c[1] === c[3]) {
			continue;
		}
		walls.push({
			c,
			levels: levels.map(level => level.id),
			light,
			move,
			sight,
			sound,
			dir: side.direction,
			threshold: {light: threshold.light, sight: threshold.sight, sound: threshold.sound, attenuation: threshold.attenuation}
		});
	}
	return walls;
}

const placementOf = ({bottom, top}) => (bottom && top ? 'both' : bottom ? 'bottom' : top ? 'top' : null);

async function convertRegionsFromModule(scene, options, skipped) {
	let converted = 0;
	const walls = [];
	for (const region of scene.regions) {
		const groups = new Map();
		const replaced = [];
		for (const behavior of region.behaviors.filter(isModuleBehavior)) {
			const equivalent = coreEquivalentOf(behavior, region, options);
			if (equivalent.reason) {
				skipped.push({scene, region, name: behavior.name, reason: commonText(`reason.${equivalent.reason}`)});
				continue;
			}
			replaced.push(behavior.id);
			walls.push(...(equivalent.walls ?? []));
			if (!equivalent.fields) {
				continue;
			}
			const key = `${equivalent.placement},${behavior.disabled}`;
			if (!groups.has(key)) {
				groups.set(key, {placement: equivalent.placement, disabled: behavior.disabled, fields: {}});
			}
			const group = groups.get(key);
			for (const [name, on] of Object.entries(equivalent.fields)) {
				group.fields[name] ||= on;
			}
		}
		if (groups.size) {
			const surfaces = [...groups.values()].map(({placement, disabled, fields}) => ({
				type: 'defineSurface',
				name: typeLabel('defineSurface'),
				disabled,
				system: {placement, light: false, move: false, sight: false, sound: false, occlusion: false, exposure: false, culling: false, ...fields}
			}));
			await region.createEmbeddedDocuments('RegionBehavior', surfaces);
		}
		if (replaced.length) {
			await region.deleteEmbeddedDocuments('RegionBehavior', replaced);
		}
		converted += replaced.length;
	}
	if (walls.length) {
		await scene.createEmbeddedDocuments('Wall', walls);
	}
	return converted;
}

// A wall's own heights become the levels they cover whole, as core has walls per level.
async function convertWallHeights(scene, skipped) {
	const updates = [];
	for (const wall of scene.walls.filter(hasWallHeight)) {
		const ownBottom = wallDocuments.wallElevationOverride(wall, 'bottom');
		const ownTop = wallDocuments.wallElevationOverride(wall, 'top');
		const levels = scene.levels.filter(level => wall.includedInLevel(level));
		const covered = levelsCoveredWhole(levels, level => wallDocuments.wallElevationRange(ownBottom, ownTop, level));
		const name = `${game.i18n.localize('DOCUMENT.Wall')} (${wall.c.join(', ')})`;
		if (!covered) {
			skipped.push({scene, name, reason: commonText('reason.wall-height')});
			continue;
		}
		if (!covered.length) {
			skipped.push({scene, name, reason: commonText('reason.wall-no-level')});
			continue;
		}
		updates.push({_id: wall.id, levels: covered.map(level => level.id), ...Object.fromEntries(WALL_FLAGS.map(flag => [`flags.${constants.MODULE_ID}.-=${flag}`, null]))});
	}
	if (updates.length) {
		await scene.updateEmbeddedDocuments('Wall', updates);
	}
	return updates.length;
}

async function convertFromModule(scene, options) {
	const skipped = [];
	let converted = await convertRegionsFromModule(scene, options, skipped);
	if (options.heights) {
		converted += await convertWallHeights(scene, skipped);
	}
	return {converted, skipped};
}

// The menus

const regionBehaviorCount = (scene, isConverted) => scene.regions.reduce((sum, region) => sum + region.behaviors.filter(isConverted).length, 0);

const MENUS = {
	[TO_KEY]: {
		count: scene => regionBehaviorCount(scene, isDefineSurface),
		options: () => TO_OPTIONS.map(({name, type}) => ({name, label: typeLabel(type)})),
		convert: convertToModule
	},
	[FROM_KEY]: {
		count: scene => regionBehaviorCount(scene, isModuleBehavior) + scene.walls.filter(hasWallHeight).length,
		options: () => [
			{name: 'surfaces', label: typeLabel('defineSurface')},
			{name: 'walls', label: game.i18n.localize('DOCUMENT.Walls')},
			{name: 'heights', label: commonText('heights')}
		],
		convert: convertFromModule
	}
};

async function askAndConvert(menuKey) {
	const menu = MENUS[menuKey];
	const viewed = canvas.scene;
	const escape = foundry.utils.escapeHTML;
	const radio = (value, label, checked) => `<label class="checkbox"><input type="radio" name="scope" value="${value}" ${checked ? 'checked' : ''}> ${label}</label>`;
	const sceneLabel = viewed ? `${commonText('viewed')} (${escape(viewed.name)}, ${menu.count(viewed)})` : null;
	const total = game.scenes.reduce((sum, scene) => sum + menu.count(scene), 0);
	const checkboxes = menu
		.options()
		.map(({name, label}) => `<label class="checkbox"><input type="checkbox" name="${name}" checked> ${escape(label)}</label>`)
		.join('');
	const content = `
		<p>${game.i18n.localize(textKey(menuKey, 'explain'))}</p>
		<p><i class="fa-solid fa-triangle-exclamation" inert></i> <strong>${commonText('irreversible')}</strong></p>
		<div class="form-group stacked"><label>${commonText('scope')}</label><div class="form-fields">
			${sceneLabel ? radio('viewed', sceneLabel, true) : ''}
			${radio('all', `${commonText('all')} (${total})`, !sceneLabel)}
		</div></div>
		<div class="form-group stacked"><label>${commonText('create')}</label><div class="form-fields">${checkboxes}</div></div>`;
	const options = await foundry.applications.api.DialogV2.input({
		window: {title: textKey(menuKey, 'name'), icon: 'fa-solid fa-right-left'},
		content,
		ok: {label: commonText('convert'), icon: 'fa-solid fa-right-left'}
	});
	if (!options) {
		return null;
	}
	const scenes = options.scope === 'viewed' && viewed ? [viewed] : [...game.scenes];
	let converted = 0;
	const skipped = [];
	for (const scene of scenes) {
		const result = await menu.convert(scene, options);
		converted += result.converted;
		skipped.push(...result.skipped);
	}
	ui.notifications.info(commonText('done', {count: converted}));
	if (skipped.length) {
		await showSkipped(skipped, scenes.length > 1);
	}
	return {converted, skipped};
}

function showSkipped(skipped, withScene) {
	const escape = foundry.utils.escapeHTML;
	const rows = skipped
		.map(({scene, region, name, reason}) => {
			const where = [withScene || !region ? scene.name : null, region?.name].filter(Boolean).map(escape).join(' › ');
			return `<li><strong>${where}</strong>: ${escape(name)} — ${escape(reason)}</li>`;
		})
		.join('');
	return foundry.applications.api.DialogV2.prompt({
		window: {title: `${COMMON_KEY}.skipped-title`, icon: 'fa-solid fa-triangle-exclamation'},
		content: `<p>${commonText('skipped')}</p><ul>${rows}</ul>`
	});
}

// Opened by a menu button: asks and converts, with no window of its own.
class ConvertToModuleMenu extends foundry.applications.api.ApplicationV2 {
	async render() {
		await askAndConvert(TO_KEY);
		return this;
	}
}

class ConvertFromModuleMenu extends foundry.applications.api.ApplicationV2 {
	async render() {
		await askAndConvert(FROM_KEY);
		return this;
	}
}

// The two buttons share one row, one at each end, each showing where it converts as symbols (core a d20, this module a
// puzzle piece, as Foundry shows modules), its name as a tooltip.
const CORE_ICON = 'fa-dice-d20';
const MODULE_ICON = 'fa-puzzle-piece';

function showAsSymbols(button, fromIcon, toIcon) {
	const name = button.textContent.trim();
	button.replaceChildren(...[fromIcon, 'fa-arrow-right', toIcon].map(icon => Object.assign(document.createElement('i'), {className: `fa-solid ${icon}`, inert: true})));
	button.dataset.tooltip = name;
	button.setAttribute('aria-label', name);
	Object.assign(button.style, {flex: '0 0 auto', width: 'auto', gap: '0.4rem', paddingInline: '0.75rem'});
}

function arrangeMenus(settingsConfig, element) {
	const buttonOf = key => element.querySelector(`button[data-key="${constants.MODULE_ID}.${key}"]`);
	const toButton = buttonOf(TO_KEY);
	const fromButton = buttonOf(FROM_KEY);
	if (!toButton || !fromButton) {
		return;
	}
	const row = toButton.closest('.form-group');
	fromButton.closest('.form-group').remove();
	showAsSymbols(toButton, CORE_ICON, MODULE_ICON);
	showAsSymbols(fromButton, MODULE_ICON, CORE_ICON);
	row.replaceChildren(toButton, fromButton);
	Object.assign(row.style, {display: 'flex', flexWrap: 'nowrap', justifyContent: 'space-between'});
}

export function install() {
	Hooks.on('renderSettingsConfig', arrangeMenus);
	Hooks.once('init', () => {
		for (const [key, type] of [
			[TO_KEY, ConvertToModuleMenu],
			[FROM_KEY, ConvertFromModuleMenu]
		]) {
			game.settings.registerMenu(constants.MODULE_ID, key, {name: textKey(key, 'name'), label: textKey(key, 'label'), icon: 'fa-solid fa-right-left', type, restricted: true});
		}
	});
}
