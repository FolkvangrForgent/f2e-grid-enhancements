// Remember Under Surfaces: core keeps only where a user explored, and draws explored ground with what the canvas shows now, so
// art a token saw under (a rampart walk, a roof) comes back over it once the token leaves. This remembers, per elevation of the
// token that saw it, where each token's line of sight reached into the occluding regions above it, and keeps that art hidden
// there outside what is seen now. It is saved in the user's FogExploration of the scene and level, so a fog reset clears it.

import * as constants from '../constants.js';
import * as patches from '../foundry/patch.js';
import * as settings from '../foundry/setting.js';
import * as clippers from '../geometry/clipper.js';
import * as simplify from '../geometry/simplify.js';

export const SETTING_KEY = 'general.visualization.remember-under-surfaces';
const FLAG = 'explored-under-surfaces';
const SAVE_DELAY_MILLISECONDS = 2000;

// a seen area is simplified within this many pixels, then grown by twice it so it still covers what was seen; drawn, it is
// cut to the regions again, so their edges stay exact
const SIMPLIFY_TOLERANCE_PIXELS = 1;
const GROWTH_PIXELS = 2 * SIMPLIFY_TOLERANCE_PIXELS;

/**
 * @typedef {object} Memory
 * @property {FogExploration|null} exploration  The exploration it belongs to, or null before core made one.
 * @property {string|undefined} sceneId
 * @property {string|undefined} levelId
 * @property {Map<number, number[][]>} areasByElevation  Flat paths, outlines with a positive area and holes a negative one.
 * @property {boolean} isUnsaved
 */

/** @type {Memory} */
let memory = emptyMemory(null);

function emptyMemory(exploration) {
	// the module loads before Foundry has made its canvas global
	const scene = globalThis.canvas?.scene;
	return {exploration, sceneId: scene?.id, levelId: scene?._view, areasByElevation: new Map(), isUnsaved: false};
}

function savedMemory(exploration) {
	const loaded = emptyMemory(exploration);
	const entries = exploration?.flags?.[constants.MODULE_ID]?.[FLAG];
	for (const {elevation, paths} of Array.isArray(entries) ? entries : []) {
		if (Number.isFinite(elevation) && Array.isArray(paths)) {
			loaded.areasByElevation.set(
				elevation,
				paths.filter(path => Array.isArray(path) && path.length >= 6)
			);
		}
	}
	return loaded;
}

const serializedMemory = () => [...memory.areasByElevation].map(([elevation, paths]) => ({elevation, paths: paths.map(path => path.map(Math.round))}));

export const isOn = () => settings.get(SETTING_KEY) && !!canvas.fog?.tokenVision && !!canvas.fog?.fogExploration;

// Core makes a new exploration document when it loads the fog of a scene or level, and again when it first saves one; memory
// made before it was saved carries over to the saved one.
function currentMemory() {
	const exploration = canvas.fog.exploration ?? null;
	if (memory.exploration === exploration) {
		return memory;
	}
	const isSameFog = memory.sceneId === canvas.scene?.id && memory.levelId === canvas.scene?._view;
	if (isSameFog && !memory.exploration?.id && memory.areasByElevation.size) {
		memory.exploration = exploration;
		if (memory.isUnsaved) {
			saveSoon();
		}
		return memory;
	}
	return (memory = savedMemory(exploration));
}

const saveSoon = foundry.utils.debounce(save, SAVE_DELAY_MILLISECONDS);

async function save() {
	const exploration = memory.exploration;
	if (!memory.isUnsaved || !exploration || canvas.fog.exploration !== exploration) {
		return;
	}
	const flagData = {[`flags.${constants.MODULE_ID}.${FLAG}`]: serializedMemory()};
	// core saves the document it made with its first exploration; the memory goes with it
	if (!exploration.id) {
		exploration.updateSource(flagData);
		return;
	}
	memory.isUnsaved = false;
	await exploration.update(flagData, {loadFog: false});
}

const flatToCorners = path => Array.from({length: path.length / 2}, (_, index) => [path[2 * index], path[2 * index + 1]]);

// Douglas-Peucker (geometry/simplify.js), split at the first corner and the one farthest from it.
function simplifiedPath(path, tolerance) {
	const corners = flatToCorners(path);
	if (corners.length < 4) {
		return path;
	}
	let farthest = 0;
	let farthestDistance = -1;
	for (let index = 1; index < corners.length; index++) {
		const distance = (corners[index][0] - corners[0][0]) ** 2 + (corners[index][1] - corners[0][1]) ** 2;
		if (distance > farthestDistance) {
			farthestDistance = distance;
			farthest = index;
		}
	}
	const kept = simplify.ringCornersKept(corners, tolerance, 0, farthest);
	return corners.filter((corner, index) => kept.has(index)).flat();
}

function grownPaths(paths, distance) {
	const offsetter = new ClipperLib.ClipperOffset(2, 0.25 * CONST.CLIPPER_SCALING_FACTOR);
	offsetter.AddPaths(
		paths.map(path => clippers.toClipperPath(path)),
		ClipperLib.JoinType.jtMiter,
		ClipperLib.EndType.etClosedPolygon
	);
	const solution = new ClipperLib.Paths();
	offsetter.Execute(solution, distance * CONST.CLIPPER_SCALING_FACTOR);
	return solution.map(path => clippers.fromClipperPath(path));
}

/**
 * Adds an area a token saw under occluding regions to the memory.
 * @param {number} elevation  The token's elevation.
 * @param {number[][]} seenPaths  Flat paths of the area, outlines with a positive area and holes a negative one.
 */
export function remember(elevation, seenPaths) {
	const current = currentMemory();
	const known = current.areasByElevation.get(elevation) ?? [];
	// a square pixel or less outside what is known is within its growth
	if (known.length && !clippers.difference(seenPaths, known).some(path => Math.abs(clippers.signedArea(path)) > 1)) {
		return;
	}
	const seen = grownPaths(
		seenPaths.map(path => simplifiedPath(path, SIMPLIFY_TOLERANCE_PIXELS)).filter(path => path.length >= 6),
		GROWTH_PIXELS
	);
	if (!seen.length) {
		return;
	}
	current.areasByElevation.set(elevation, clippers.union([...known, ...seen]));
	current.isUnsaved = true;
	saveSoon();
}

/**
 * The remembered areas, each with the elevation of the tokens that saw it.
 * @returns {{elevation: number, paths: number[][]}[]}
 */
export const remembered = () => [...currentMemory().areasByElevation].map(([elevation, paths]) => ({elevation, paths}));

function forgetOnFogReset() {
	patches.add('foundry.canvas.perception.FogManager.prototype._handleReset', (wrapped, fog, ...args) => {
		saveSoon.cancel?.();
		memory = emptyMemory(null);
		return wrapped(...args);
	});
}

// Core's save of a new exploration writes the document it made; the memory is written with every save so it goes with it.
function saveWithFog() {
	patches.add('foundry.canvas.perception.FogManager.prototype._prepareFogUpdateData', (wrapped, fog, ...args) => {
		const updateData = wrapped(...args);
		if (isOn() && memory.exploration === fog.exploration && memory.areasByElevation.size) {
			foundry.utils.setProperty(updateData, `flags.${constants.MODULE_ID}.${FLAG}`, serializedMemory());
			memory.isUnsaved = false;
		}
		return updateData;
	});
}

function registerRememberUnderSurfacesSetting() {
	settings.register(
		SETTING_KEY,
		new foundry.data.fields.BooleanField({
			required: true,
			persisted: true,
			nullable: false,
			initial: true
		})
	);
	settings.listen(SETTING_KEY, () => {
		if (canvas?.ready) {
			canvas.perception.update({refreshOcclusion: true});
		}
	});
}

export function install() {
	Hooks.once('init', () => {
		registerRememberUnderSurfacesSetting();
		forgetOnFogReset();
		saveWithFog();
	});
}
