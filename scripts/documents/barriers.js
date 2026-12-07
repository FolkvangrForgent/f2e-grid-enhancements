import * as caches from '../cache.js';
import * as constants from '../constants.js';
import * as edgeGeometry from '../geometry/edges.js';
import * as roofs from '../geometry/roof.js';
import * as grids from './grid.js';

export const BARRIER_BEHAVIOR_TYPE = 'f2e-grid-enhancements.barrier';
export const isDefineBarrier = behavior => behavior.type === BARRIER_BEHAVIOR_TYPE;

// As core places surfaces (Scene#updateSurfaces): a flat region's one face takes every placement. Unbounded ends are
// included (as null) for the caller to leave out.
export function placedElevations(region, onBottom, onTop) {
	const {bottom, top} = region.elevation;
	if (bottom === top) {
		return onBottom || onTop ? [bottom] : [];
	}
	const elevations = [];
	if (onBottom) {
		elevations.push(bottom);
	}
	if (onTop) {
		elevations.push(top);
	}
	return elevations;
}

// Core's token.attachments.regions misses regions created with their scene, so the scene's regions are searched.
export const regionsAttachedTo = token => token.parent?.regions.filter(region => region.attachment.token === token) ?? [];

export const ROOF_FIELD_DEFAULTS = {shape: 'none', pitch: 0, direction: 0, ridge: 50, ridgeCount: 1, lowerGable: 0, upperGable: 0};

// The behavior whose roof the region has: the first enabled Define Barrier behavior that gives one (the others' roofs are
// left out). Null when none does.
export function roofBehavior(region) {
	for (const behavior of region.behaviors) {
		if (behavior.disabled || !isDefineBarrier(behavior)) {
			continue;
		}
		const roof = behavior.system.roof;
		if (roofs.ROOF_SHAPES.includes(roof?.shape) && roof.pitch > 0) {
			return behavior;
		}
	}
	return null;
}

// Inactive regions (hidden, or attached to a hidden token) have none, as core treats their surfaces.
export function regionRoof(region) {
	const roof = region.active ? roofBehavior(region)?.system.roof : null;
	if (!roof) {
		return null;
	}
	return Object.fromEntries(Object.entries(ROOF_FIELD_DEFAULTS).map(([name, defaultValue]) => [name, roof[name] ?? defaultValue]));
}

// Whether the barrier blocks at the region's sides. A roof rises from the bottom, so a roofed region's sides (its gable ends)
// are part of the roof, and take the top's placement.
export const blocksAtSides = (region, barrier, roof = regionRoof(region)) => (roof ? barrier.top : barrier.sides);

// Whether the region's top surface (flat or its roof) is lit where it is the floor a source sees: not when any enabled Define
// Barrier behavior on it has Reveal Top off.
export function regionTopShown(region) {
	return !region.behaviors.some(behavior => !behavior.disabled && isDefineBarrier(behavior) && behavior.system.roof?.show === false);
}

// Cached per region shape and roof, since the index, the roof plan and the behavior's window all ask and the straight
// skeleton is costly.
const roofFacesCacheOf = caches.create(16);
export function regionRoofFaces(region, roof = regionRoof(region)) {
	if (!roof || !roofs.ROOF_SHAPES.includes(roof.shape)) {
		return null;
	}
	const top = region.elevation.top ?? Infinity;
	const bottom = region.elevation.bottom ?? -Infinity;
	const pixelsPerUnit = grids.gridUnitPixels(region.parent.grid);
	const roofKey = [...Object.keys(ROOF_FIELD_DEFAULTS).map(name => roof[name]), top, bottom, pixelsPerUnit].join('|');
	return roofFacesCacheOf(region.polygonTree).getOrCompute(roofKey, () => roofs.roofFaces(edgeGeometry.regionOutlines(region), roof, top, bottom, pixelsPerUnit));
}

// Darkness follows light, as for walls; thresholds are in pixels.
export function regionBarriers(region, pixelsPerUnit) {
	if (!region.active) {
		return constants.EMPTY_ARRAY;
	}
	const barriers = [];
	for (const behavior of region.behaviors) {
		if (behavior.disabled || !isDefineBarrier(behavior)) {
			continue;
		}
		const {bottom, top, sides, light, move, sight, sound, direction, threshold} = behavior.system;
		const gridUnitsToPixels = distance => (distance ? distance * pixelsPerUnit : null);
		barriers.push({
			behavior,
			bottom,
			top,
			sides,
			senses: {light, darkness: light, move, sight, sound},
			thresholds: {light: gridUnitsToPixels(threshold.light), darkness: gridUnitsToPixels(threshold.light), sight: gridUnitsToPixels(threshold.sight), sound: gridUnitsToPixels(threshold.sound)},
			attenuation: threshold.attenuation,
			direction
		});
	}
	return barriers.length ? barriers : constants.EMPTY_ARRAY;
}
