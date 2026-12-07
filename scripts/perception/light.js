// Lit and in-darkness tests by the raycast, which core does flat from the drawn shape: the point must be within the source's
// polygon without walls, within its reach vertically (a priority light reaches every height, a darkness its sphere), and
// unblocked by barriers restricting its type unless its walls are off.

import * as sourceVolumes from '../documents/source-volumes.js';
import * as raycast from '../raycast.js';
import * as sourceReplicas from './source-replicas.js';

const ROUNDING_TOLERANCE = 1e-8;

// Sources are left out: the source's polygon without walls is already cut by their edges.
function isBlockedFromSource(source, point, type) {
	const origin = {x: source.data.x, y: source.data.y, elevation: source.data.elevation ?? 0};
	const destination = {x: point.x, y: point.y, elevation: point.elevation ?? origin.elevation};
	const level = sourceReplicas.perceptionLevel(source);
	return raycast.isBlocked(level?.parent ?? canvas.scene, origin, destination, {edgeRestrictionType: type, level, radius: source.radius, sources: false});
}

// Each plan polygon's bounding box, so a point well away from a source is turned down without testing its polygon.
const boundsByPolygon = new WeakMap();
function isNearPolygon(polygon, x, y, margin) {
	let bounds = boundsByPolygon.get(polygon);
	if (!bounds) {
		boundsByPolygon.set(polygon, (bounds = polygon.getBounds()));
	}
	return x >= bounds.left - margin && x <= bounds.right + margin && y >= bounds.top - margin && y <= bounds.bottom + margin;
}

// Core's priority lights reach every height.
function isInLightReach(source, point) {
	if (!(source.data.priority > 0)) {
		const distanceZ = Math.abs((point.elevation ?? 0) - (source.data.elevation ?? 0)) * canvas.dimensions.distancePixels;
		if (distanceZ > source.data.radius + ROUNDING_TOLERANCE) {
			return false;
		}
	}
	const polygon = sourceVolumes.planPolygon(source);
	return !!polygon && isNearPolygon(polygon, point.x, point.y, 0) && polygon.contains(point.x, point.y);
}

// Within its sphere (every height for an unbounded radius), as its volume is; in plan, a pixel either way counts, as core tests it.
function isInDarknessReach(source, point) {
	const radius = source.radius;
	if (Number.isFinite(radius)) {
		const dx = point.x - source.data.x;
		const dy = point.y - source.data.y;
		const dz = ((point.elevation ?? 0) - (source.data.elevation ?? 0)) * canvas.dimensions.distancePixels;
		if (Math.hypot(dx, dy, dz) > radius + 1) {
			return false;
		}
	}
	const polygon = sourceVolumes.planPolygon(source);
	if (!polygon || !isNearPolygon(polygon, point.x, point.y, 1)) {
		return false;
	}
	for (let dx = -1; dx <= 1; dx++) {
		for (let dy = -1; dy <= 1; dy++) {
			if (polygon.contains(point.x + dx, point.y + dy)) {
				return true;
			}
		}
	}
	return false;
}

// Whether nothing in 3D (a roof, a barrier at another height) blocks the point from a light or darkness, its walls on.
export const isUnblockedFromSource = (source, point) => source.data.walls === false || !isBlockedFromSource(source, point, source.constructor.sourceType);

// PointLightSource#testPoint (perception/sources.js)
export function testLightPoint(source, point) {
	if (!source.shape || !isInLightReach(source, point)) {
		return false;
	}
	return isUnblockedFromSource(source, point);
}

// PointDarknessSource#testPoint (perception/sources.js)
export function testDarknessPoint(source, point) {
	if (!source.shape || !isInDarknessReach(source, point)) {
		return false;
	}
	return isUnblockedFromSource(source, point);
}
