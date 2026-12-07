// What Reveal Under Surfaces (surface-reveal.js) opened stays open on explored ground: core keeps only where a user explored, and draws explored ground with what the canvas shows now, so
// art a token saw under (a rampart walk, a roof) comes back over it once the token leaves. This remembers where each token's
// line of sight reached into the occluding regions above it, and keeps that art hidden there outside what is seen now.
//
// Areas are kept by their ceiling: the elevation of the lowest occluding surface above the token's eyes. Which regions a token sees
// in under changes only as it passes a surface, so tokens with the same ceiling share one area, whatever their elevation (one
// for every frame of a climb) or level; and an area opens only art at or above its ceiling, so what was seen from on top of a
// surface never opens it. It is saved in the user's FogExploration of the scene and level, so a fog reset clears it.

import * as constants from '../constants.js';
import * as clippers from '../geometry/clipper.js';
import * as simplify from '../geometry/simplify.js';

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
 * @property {Map<number, number[][]>} areasByCeiling  Flat paths, outlines with a positive area and holes a negative one.
 * @property {boolean} isUnsaved
 */

/** @type {Memory} */
let memory = emptyMemory(null);

function emptyMemory(exploration) {
	// the module loads before Foundry has made its canvas global
	const scene = globalThis.canvas?.scene;
	return {exploration, sceneId: scene?.id, levelId: scene?._view, areasByCeiling: new Map(), isUnsaved: false};
}

/**
 * The elevation of the lowest occluding surface above the elevation, or null.
 * @param {RegionSurface[]} surfaces  The viewed level's occluding surfaces.
 * @param {number} elevation
 * @returns {number|null}
 */
export function ceilingAbove(surfaces, elevation) {
	const ceiling = Math.min(...surfaces.map(surface => surface.elevation).filter(surfaceElevation => surfaceElevation > elevation));
	return Number.isFinite(ceiling) ? ceiling : null;
}

// Entries were once saved by the token's elevation, one for each it had on its way: those are joined by their ceiling now.
function savedMemory(exploration, surfaces) {
	const loaded = emptyMemory(exploration);
	const entries = exploration?.flags?.[constants.MODULE_ID]?.[FLAG];
	for (const {ceiling: savedCeiling, elevation, paths} of Array.isArray(entries) ? entries : []) {
		const isByElevation = savedCeiling === undefined && Number.isFinite(elevation);
		const ceiling = isByElevation ? ceilingAbove(surfaces, elevation) : savedCeiling;
		loaded.isUnsaved ||= isByElevation;
		if (!Number.isFinite(ceiling) || !Array.isArray(paths)) {
			continue;
		}
		const areas = paths.filter(path => Array.isArray(path) && path.length >= 6);
		const known = loaded.areasByCeiling.get(ceiling);
		loaded.areasByCeiling.set(ceiling, known ? clippers.union([...known, ...areas]) : areas);
	}
	return loaded;
}

const serializedMemory = () => [...memory.areasByCeiling].map(([ceiling, paths]) => ({ceiling, paths: paths.map(path => path.map(Math.round))}));

export const isExploring = () => !!canvas.fog?.tokenVision && !!canvas.fog?.fogExploration;

// Core makes a new exploration document when it loads the fog of a scene or level, and again when it first saves one; memory
// made before it was saved carries over to the saved one.
function currentMemory(surfaces) {
	const exploration = canvas.fog.exploration ?? null;
	if (memory.exploration === exploration) {
		return memory;
	}
	const isSameFog = memory.sceneId === canvas.scene?.id && memory.levelId === canvas.scene?._view;
	if (isSameFog && !memory.exploration?.id && memory.areasByCeiling.size) {
		memory.exploration = exploration;
		if (memory.isUnsaved) {
			saveSoon();
		}
		return memory;
	}
	memory = savedMemory(exploration, surfaces);
	if (memory.isUnsaved) {
		saveSoon();
	}
	return memory;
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
 * @param {RegionSurface[]} surfaces  The viewed level's occluding surfaces.
 * @param {number} elevation  The elevation it was seen from.
 * @param {number[][]} seenPaths  Flat paths of the area, outlines with a positive area and holes a negative one.
 */
export function remember(surfaces, elevation, seenPaths) {
	const ceiling = ceilingAbove(surfaces, elevation);
	if (ceiling === null) {
		return;
	}
	const current = currentMemory(surfaces);
	const known = current.areasByCeiling.get(ceiling) ?? [];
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
	current.areasByCeiling.set(ceiling, clippers.union([...known, ...seen]));
	current.isUnsaved = true;
	saveSoon();
}

/**
 * The remembered areas, each to be drawn as seen from just below its ceiling.
 * @param {RegionSurface[]} surfaces  The viewed level's occluding surfaces.
 * @returns {{elevation: number, paths: number[][]}[]}
 */
export const remembered = surfaces => [...currentMemory(surfaces).areasByCeiling].map(([ceiling, paths]) => ({elevation: Math.nextDown(ceiling), paths}));

// When the fog is reset.
export function forget() {
	saveSoon.cancel?.();
	memory = emptyMemory(null);
}

// The update core saves the exploration with, with the memory. Core's save of a new exploration writes the document it made, so
// the memory is written with every save to go with it.
export function withMemory(exploration, updateData) {
	if (memory.exploration === exploration && memory.areasByCeiling.size) {
		foundry.utils.setProperty(updateData, `flags.${constants.MODULE_ID}.${FLAG}`, serializedMemory());
		memory.isUnsaved = false;
	}
	return updateData;
}
