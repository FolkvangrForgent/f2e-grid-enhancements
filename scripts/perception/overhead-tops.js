// Explore Surfaces From Above: what becomes of the tops of overhead surfaces (a rampart walk, a roof) in the fog of war. Fog has no
// height, so once a token high over its level saw the top of one, the ground under it counts as explored too. With the
// setting off, that top is left out of the fog of the token's level and saved to the fog of the level it is on (visibility-group.js
// draws each, fog-manager.js saves it); the ground beside it is the level's own and stays.
//
// A top is the face of a region that stops sight (a Define Barrier, or a core Define Surface) at or above its level's top, and
// at or below the token's eyes: the line of sight ends on the highest of those at each point.

import * as settings from '../foundry/setting.js';
import * as clippers from '../geometry/clipper.js';
import * as coreSurfaces from '../region/barrier/core-surfaces.js';

const SETTING_KEY = 'general.visualization.explore-surfaces-from-above';

/**
 * @typedef {object} TopsCut  What is left out of a level's fog, and where it goes.
 * @property {string} key
 * @property {number[][]} paths  Flat paths of every top, outlines with a positive area and holes a negative one.
 * @property {{levelId: string, paths: number[][]}[]} tops  The same by the level each is on, less the higher ones over it.
 */

/**
 * The elevation a vision source's line of sight was made from. While its token moves that can be a few frames behind, and one
 * made above a surface must not count as seen from below it.
 * @param {PointVisionSource} vision
 * @returns {number}
 */
export const elevationSeenFrom = vision => vision.los?.litFromElevation ?? vision.elevation;

const regionPaths = region => region.clipperPaths.map(path => clippers.fromClipperPath(path));

const bottomOf = level => level.elevation.bottom ?? -Infinity;
const topOf = level => level.elevation.top ?? Infinity;

function cutAtOrBelow(scene, savedLevel, faces, key) {
	const pathsByLevel = new Map();
	let higher = [];
	// highest first: a lower top is not seen under a higher one
	for (const {region, elevation} of faces.toReversed()) {
		const paths = regionPaths(region);
		const level = scene.levels.find(other => other.id !== savedLevel.id && elevation >= bottomOf(other) && elevation < topOf(other));
		if (level) {
			pathsByLevel.set(level.id, [...(pathsByLevel.get(level.id) ?? []), ...clippers.difference(paths, higher)]);
		}
		higher = clippers.union([...higher, ...paths]);
	}
	const tops = [...pathsByLevel].map(([levelId, paths]) => ({levelId, paths: clippers.union(paths)}));
	return {key, paths: higher, tops: tops.filter(({paths}) => paths.length)};
}

/**
 * The tops seen from the elevation that are no part of the level whose fog is saved, or null.
 * @param {Level} savedLevel
 * @param {number} elevation  The eyes'.
 * @returns {TopsCut|null}
 */
export function topsCut(savedLevel, elevation) {
	const viewedLevel = canvas.level;
	if (!savedLevel || !viewedLevel || settings.get(SETTING_KEY)) {
		return null;
	}
	const scene = canvas.scene;
	const levelTop = topOf(savedLevel);
	if (elevation < levelTop) {
		return null;
	}
	const faces = coreSurfaces.sightStoppingFaces(scene, viewedLevel).filter(face => face.elevation >= levelTop && face.elevation <= elevation);
	if (!faces.length) {
		return null;
	}
	const levelsKey = scene.levels.map(level => `${level.id}:${level.elevation.bottom}:${level.elevation.top}`).join();
	const key = `${viewedLevel.id}|${savedLevel.id}|${faces.at(-1).elevation}|${levelsKey}`;
	return coreSurfaces.cachedWithSurfaces(scene, key, () => cutAtOrBelow(scene, savedLevel, faces, key));
}

export function install() {
	Hooks.once('init', () =>
		settings.register(
			SETTING_KEY,
			new foundry.data.fields.BooleanField({
				required: true,
				persisted: true,
				nullable: false,
				initial: false
			})
		)
	);
}
