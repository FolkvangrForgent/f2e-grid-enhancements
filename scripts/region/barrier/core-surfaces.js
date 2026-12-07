// The surfaces Define Barrier, Define Occlusion, Define Exposure and Define Culling behaviors give core (Scene#getSurfaces), beside its own
// Define Surface ones:
// - Occlusion, exposure and culling, from Define Occlusion, Define Exposure and Define Culling (region/surface-features.js),
//   whatever the perception settings: core alone does these.
// - Light, darkness, sight and sound while the setting is off (region/barrier/core-handoff.js): a surface blocks a type or
//   not, from both sides, so Normal, Proximity and Reverse Proximity block and Limited does not. Movement is never handed
//   over: the raycast decides it whatever the setting.
//
// A roofed top is one surface per face, at the face's lowest point, standing for a region of the face's outline alone (core
// reads a surface's region for its outline, bounds and elevation range): core treats it as a floor face, so a token anywhere
// under the roof is under it and one on it is not. Core's surfaces are flat, so exposure of a sloped face is approximate.
//
// A barrier surface counts on a level the region is on and on any level that sees one of those (level visibility); core
// matches its own surfaces on the region's levels alone.

import * as barrierDocuments from '../../documents/barriers.js';
import * as surfaceFeatures from '../../documents/surface-features.js';
import * as patches from '../../foundry/patch.js';
import * as clippers from '../../geometry/clipper.js';
import * as mode from '../../perception/mode.js';

const TYPES_HANDED_TO_CORE = ['light', 'darkness', 'sight', 'sound'];
const KEY_SUFFIX = 'f2eBarrier';
const isHandedToCore = () => mode.isHandedToCore();

const surfacesByScene = new WeakMap();

function emptySurface(key, region, elevation) {
	return {
		key,
		region,
		elevation,
		light: false,
		darkness: false,
		move: false,
		sight: false,
		sound: false,
		occlusion: false,
		exposure: false,
		culling: false
	};
}

// What core reads of a region, for one roof face.
function roofFaceRegion(region, piece) {
	const solution = clippers.clip(
		piece.paths.map(path => clippers.toClipperPath(path)),
		[],
		ClipperLib.ClipType.ctUnion,
		new ClipperLib.PolyTree()
	);
	const polygonTree = foundry.data.regionShapes.RegionPolygonTree.fromClipperPolyTree(solution);
	return {
		id: region.id,
		uuid: region.uuid,
		parent: region.parent,
		document: region,
		object: region.object,
		active: region.active,
		levels: region.levels,
		elevation: {bottom: piece.low, top: piece.high},
		polygonTree,
		bounds: polygonTree.bounds,
		clipperPaths: polygonTree.clipperPaths,
		includedInLevel: level => region.includedInLevel(level)
	};
}

function sceneBarrierSurfaces(scene) {
	const {NORMAL} = CONST.EDGE_SENSE_TYPES;
	const handedToCore = isHandedToCore();
	const surfaces = [];
	for (const region of scene.regions) {
		// each behavior's placements and the surface fields it turns on there
		const placements = [];
		for (const barrier of barrierDocuments.regionBarriers(region, scene.dimensions.distancePixels)) {
			const types = handedToCore ? TYPES_HANDED_TO_CORE.filter(type => barrier.senses[type] >= NORMAL) : [];
			placements.push({bottom: barrier.bottom, top: barrier.top, names: types});
		}
		for (const {feature, bottom, top} of surfaceFeatures.regionSurfaceFeatures(region)) {
			placements.push({bottom, top, names: [feature]});
		}
		if (!placements.some(placement => placement.names.length)) {
			continue;
		}
		const roofedTop = barrierDocuments.regionRoofFaces(region);
		const flatSurfaces = new Map();
		const roofSurfaces = new Map();
		for (const {bottom, top, names} of placements) {
			if (!names.length) {
				continue;
			}
			const mark = surface => {
				for (const name of names) {
					surface[name] = true;
				}
			};
			const roofed = roofedTop && top;
			for (const elevation of barrierDocuments.placedElevations(region, bottom, top && !roofed)) {
				if (!Number.isFinite(elevation)) {
					continue;
				}
				if (!flatSurfaces.has(elevation)) {
					flatSurfaces.set(elevation, emptySurface(`${region.id},${elevation},${KEY_SUFFIX}`, region, elevation));
				}
				mark(flatSurfaces.get(elevation));
			}
			if (roofed) {
				roofedTop.pieces.forEach((piece, index) => {
					if (!roofSurfaces.has(index)) {
						roofSurfaces.set(index, emptySurface(`${region.id},roof${index},${KEY_SUFFIX}`, roofFaceRegion(region, piece), piece.low));
					}
					mark(roofSurfaces.get(index));
				});
			}
		}
		surfaces.push(...flatSurfaces.values(), ...roofSurfaces.values());
	}
	return surfaces.sort((first, second) => first.elevation - second.elevation);
}

// The level as a document, from a level or its id.
function isOnLevelOrSeen(surface, scene, level) {
	const region = surface.region;
	if (region.includedInLevel(level)) {
		return true;
	}
	const levelDocument = typeof level === 'string' ? scene.levels.get(level) : level;
	const seenLevelIds = levelDocument?.visibility?.levels ?? [];
	return seenLevelIds.some(id => region.levels.has(id));
}

// As core filters its own, but by level visibility.
function surfaceMatches(surface, scene, {type, level, occlusion, exposure, culling}) {
	if (level !== undefined && !isOnLevelOrSeen(surface, scene, level)) {
		return false;
	}
	if (type !== undefined && !surface[type]) {
		return false;
	}
	if (occlusion !== undefined && surface.occlusion !== occlusion) {
		return false;
	}
	if (exposure !== undefined && surface.exposure !== exposure) {
		return false;
	}
	if (culling !== undefined && surface.culling !== culling) {
		return false;
	}
	return true;
}

function mergeSortedByElevation(first, second) {
	const merged = [];
	let firstIndex = 0;
	let secondIndex = 0;
	while (firstIndex < first.length || secondIndex < second.length) {
		if (secondIndex >= second.length || (firstIndex < first.length && first[firstIndex].elevation <= second[secondIndex].elevation)) {
			merged.push(first[firstIndex++]);
		} else {
			merged.push(second[secondIndex++]);
		}
	}
	return merged;
}

function surfacesCacheOf(scene) {
	let cache = surfacesByScene.get(scene);
	if (!cache) {
		surfacesByScene.set(scene, (cache = {surfaces: sceneBarrierSurfaces(scene), results: new Map(), derived: new Map()}));
	}
	return cache;
}

// Every surface the scene's barriers give core now.
export const barrierSurfaces = scene => surfacesCacheOf(scene).surfaces;

// Kept until the scene's surfaces change.
export function cachedWithSurfaces(scene, key, compute) {
	const {derived} = surfacesCacheOf(scene);
	if (!derived.has(key)) {
		derived.set(key, compute());
	}
	return derived.get(key);
}

// The barriers' tops and bottoms that stop sight, whether core was given them or not; a roof by its faces, as above.
function sceneSightStoppingFaces(scene) {
	const faces = [];
	for (const region of scene.regions) {
		const barriers = barrierDocuments.regionBarriers(region, scene.dimensions.distancePixels).filter(barrier => barrier.senses.sight >= CONST.EDGE_SENSE_TYPES.NORMAL);
		if (!barriers.length) {
			continue;
		}
		const roofedTop = barrierDocuments.regionRoofFaces(region);
		const isOnBottom = barriers.some(barrier => barrier.bottom);
		const isOnTop = barriers.some(barrier => barrier.top);
		faces.push(...barrierDocuments.placedElevations(region, isOnBottom, isOnTop && !roofedTop).map(elevation => ({region, elevation})));
		if (roofedTop && isOnTop) {
			faces.push(...roofedTop.pieces.map(piece => ({region: roofFaceRegion(region, piece), elevation: piece.low})));
		}
	}
	return faces.filter(face => Number.isFinite(face.elevation));
}

/**
 * The flat faces that stop sight for the level, barriers' and core's own surfaces', lowest first.
 * @param {Scene} scene
 * @param {Level} level
 * @returns {{region: RegionDocument, elevation: number}[]}
 */
export function sightStoppingFaces(scene, level) {
	const faces = cachedWithSurfaces(scene, 'sight-stopping-faces', () => sceneSightStoppingFaces(scene));
	return [...faces.filter(face => isOnLevelOrSeen(face, scene, level)), ...scene.getSurfaces({type: 'sight', level})].sort((first, second) => first.elevation - second.elevation);
}

export function install() {
	Hooks.once('init', () => {
		patches.add('foundry.documents.Scene.prototype.getSurfaces', (wrapped, scene, options = {}) => {
			const coreSurfaces = wrapped(options);
			const cache = surfacesCacheOf(scene);
			if (!cache.surfaces.length) {
				return coreSurfaces;
			}
			const {type, level, occlusion, exposure, culling} = options;
			const filterKey = `${type || ''},${!level || typeof level === 'string' ? level || '' : level.id},${occlusion},${exposure},${culling}`;
			let result = cache.results.get(filterKey);
			// core keeps its list until its surfaces change, which clears this cache too
			if (!result || result.core !== coreSurfaces) {
				const matching = cache.surfaces.filter(surface => surfaceMatches(surface, scene, options));
				result = {core: coreSurfaces, surfaces: matching.length ? Object.freeze(mergeSortedByElevation(coreSurfaces, matching)) : coreSurfaces};
				cache.results.set(filterKey, result);
			}
			return result.surfaces;
		});
		patches.add('foundry.documents.Scene.prototype._invalidateSurfaces', (wrapped, scene, ...args) => {
			surfacesByScene.delete(scene);
			return wrapped(...args);
		});
	});
}
