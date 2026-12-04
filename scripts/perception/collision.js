// PointSourcePolygon.testCollision serves token movement (Token#constrainMovementPath, Token#checkCollision) and anything
// else asking a polygon backend. Core's defaults are kept: walls count unless the config's edgeTypes leaves them out,
// sources only for sight, light and darkness, at the config's priority, thresholds only with useThreshold, and the scene's
// boundaries as core's boundary edges.

import * as loaders from '../crate/loader.js';
import * as patches from '../foundry/patch.js';
import * as raycast from '../raycast/index.js';

// ClockwiseSweepPolygon#_determineEdgeTypes
const TYPES_INCLUDING_SOURCE_EDGES_BY_DEFAULT = new Set(['sight', 'light', 'darkness']);

// As ClockwiseSweepPolygon#_determineEdgeTypes: left out, the type's default; true includes it; false or mode 0 leaves it out.
export function edgeTypeInclusion(entry, fallbackPriority, includedByDefault = true) {
	if (entry === undefined) {
		return includedByDefault ? {included: true, priority: fallbackPriority} : {included: false};
	}
	if (entry === true) {
		return {included: true, priority: fallbackPriority};
	}
	if (!entry) {
		return {included: false};
	}
	const mode = entry.mode ?? 1;
	if (mode === 0) {
		return {included: false};
	}
	// mode 2 includes every edge of the type whatever its priority
	return {included: true, priority: mode === 2 ? -Infinity : (entry.priority ?? fallbackPriority)};
}

// The scene's boundary rectangles a ray of this type stops at, as ClockwiseSweepPolygon#_determineEdgeTypes decides: the
// canvas edge (outerBounds, Scene#dimensions.rect) by default; for sight with neither set, the scene edge (innerBounds,
// dimensions.sceneRect) from an origin inside the scene and the canvas edge from one outside it. Boundaries block every type.
function boundaryRectangles(scene, origin, type, edgeTypes = {}) {
	const {rect, sceneRect} = scene.dimensions;
	if (type === 'sight' && edgeTypes.innerBounds === undefined && edgeTypes.outerBounds === undefined) {
		return [sceneRect.contains(origin.x, origin.y) ? sceneRect : rect];
	}
	const rectangles = [];
	if (edgeTypeInclusion(edgeTypes.innerBounds, -Infinity, false).included) {
		rectangles.push(sceneRect);
	}
	if (edgeTypeInclusion(edgeTypes.outerBounds, -Infinity, true).included) {
		rectangles.push(rect);
	}
	return rectangles;
}

// Where the ray first crosses a side of the rectangle after tMin and by tMax, as a fraction of the way along; null if it
// does not.
function rectangleCrossing(rectangle, from, to, tMin, tMax) {
	const dx = to.x - from.x;
	const dy = to.y - from.y;
	let firstT = null;
	const consider = (t, along, alongMin, alongMax) => {
		if (!(t > tMin && t <= tMax) || along < alongMin || along > alongMax) {
			return;
		}
		if (firstT === null || t < firstT) {
			firstT = t;
		}
	};
	if (dx) {
		for (const sideX of [rectangle.x, rectangle.right]) {
			const t = (sideX - from.x) / dx;
			consider(t, from.y + t * dy, rectangle.y, rectangle.bottom);
		}
	}
	if (dy) {
		for (const sideY of [rectangle.y, rectangle.bottom]) {
			const t = (sideY - from.y) / dy;
			consider(t, from.x + t * dx, rectangle.x, rectangle.right);
		}
	}
	return firstT;
}

// The first boundary crossing as {point, t}, or null. Core's boundary edges have no height, so elevation does not matter.
export function boundaryCollision(scene, from, to, {type, edgeTypes, tMin = 0, tMax = 1} = {}) {
	let firstT = null;
	for (const rectangle of boundaryRectangles(scene, from, type, edgeTypes)) {
		const t = rectangleCrossing(rectangle, from, to, tMin, tMax);
		if (t !== null && (firstT === null || t < firstT)) {
			firstT = t;
		}
	}
	if (firstT === null) {
		return null;
	}
	const point = {x: from.x + (to.x - from.x) * firstT, y: from.y + (to.y - from.y) * firstT, elevation: from.elevation + (to.elevation - from.elevation) * firstT};
	return {point, t: firstT};
}

// A crossing exactly at tMin is left out, as core does. Scene boundaries count as core's boundary edges do.
function collisionsOf(scene, from, to, config, stop) {
	const {type, tMin = 0, tMax = 1, level} = config;
	const wallInclusion = edgeTypeInclusion(config.edgeTypes?.wall, -Infinity);
	const sourceInclusion = edgeTypeInclusion(config.edgeTypes?.source, config.priority ?? 0, TYPES_INCLUDING_SOURCE_EDGES_BY_DEFAULT.has(type));
	const boundary = boundaryCollision(scene, from, to, {type, edgeTypes: config.edgeTypes, tMin, tMax});
	const blockOptions = {
		edgeRestrictionType: type,
		edgeDirectionMode: config.edgeDirectionMode ?? CONST.EDGE_DIRECTION_MODES.NORMAL,
		externalRadius: config.externalRadius ?? 0,
		radius: config.radius,
		useThreshold: config.useThreshold ?? false,
		level,
		range: {min: tMin, max: tMax},
		hits: {walls: wallInclusion.included},
		sources: sourceInclusion.included,
		priority: sourceInclusion.priority
	};
	// with stop only the first matters, which one WebAssembly call gives; every collision needs every hit
	const firstCollision = stop ? raycast.firstBlock(scene, from, to, blockOptions) : null;
	const barrierCollisions = (stop ? (firstCollision ? [firstCollision] : []) : raycast.blocks(scene, from, to, blockOptions)).filter(collision => collision.t > tMin);
	if (!boundary) {
		return barrierCollisions;
	}
	// nothing past the boundary is reached
	const collisions = barrierCollisions.filter(collision => collision.t < boundary.t);
	collisions.push(boundary);
	return collisions;
}

export function install() {
	Hooks.once('init', () => {
		// The modes answer as core's do: any, a boolean; closest, the nearest collision or null; all, every collision, nearest
		// first. Collisions are PolygonVertex points with `_distance` the fraction of the way along, as core gives them. Every
		// type's backend is the same class unless a system replaces one, so each distinct backend is patched once.
		const patchedBackends = new Set();
		for (const type of CONST.EDGE_RESTRICTION_TYPES) {
			const backend = CONFIG.Canvas.polygonBackends[type];
			if (!backend || patchedBackends.has(backend)) {
				continue;
			}
			patchedBackends.add(backend);
			patches.addWhile(loaders.isWasmReady, `CONFIG.Canvas.polygonBackends.${type}.testCollision`, (wrapped, polygonClass, origin, destination, config = {}) => {
				const {mode = 'all', type: rayType, level} = config;
				const originElevation = origin.elevation ?? destination.elevation;
				if (!CONST.EDGE_RESTRICTION_TYPES.includes(rayType) || typeof originElevation !== 'number') {
					return wrapped(origin, destination, config);
				}
				// core measures between whole pixels
				const from = {x: Math.round(origin.x), y: Math.round(origin.y), elevation: originElevation};
				const to = {x: Math.round(destination.x), y: Math.round(destination.y), elevation: destination.elevation ?? originElevation};
				const collisions = collisionsOf(level?.parent ?? canvas.scene, from, to, config, mode !== 'all');
				if (mode === 'any') {
					return collisions.length > 0;
				}
				const vertices = collisions.map(collision => foundry.canvas.geometry.edges.PolygonVertex.fromPoint(collision.point, {distance: collision.t}));
				return mode === 'closest' ? (vertices[0] ?? null) : vertices;
			});
		}
	});
}
