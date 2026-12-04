// Core's tests for being lit or in darkness (EffectsCanvasGroup#testInsideLight and #testInsideDarkness: light
// perception, vision blinded by darkness, sources suppressing each other, region behaviors suppressed by light or darkness)
// use the source's drawn shape and a flat surface test, which miss wall heights, levels and barriers in 3D. Here the point
// must be within the source's reach in plan (its polygon without walls: radius, angle, other sources' edges) and vertically
// as core has it for lights (one without priority within its radius, a priority light at any height) and within its sphere
// for darkness (the volume that occludes in 3D, documents/source-volumes.js), and no barrier
// restricting the source's own type may stand between the source and the point, unless the source ignores walls.

import * as loaders from '../crate/loader.js';
import * as sourceVolumes from '../documents/source-volumes.js';
import * as patches from '../foundry/patch.js';
import * as raycast from '../raycast/index.js';

const ROUNDING_TOLERANCE = 1e-8;

// Sources are left out: the source's polygon without walls is already cut by their edges.
function isBlockedFromSource(source, point, type) {
	const origin = {x: source.data.x, y: source.data.y, elevation: source.data.elevation ?? 0};
	const destination = {x: point.x, y: point.y, elevation: point.elevation ?? origin.elevation};
	return raycast.isBlocked(source.level?.parent ?? canvas.scene, origin, destination, {edgeRestrictionType: type, level: source.level, radius: source.radius, sources: false});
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

export function install() {
	Hooks.once('init', () => {
		patches.addWhile(loaders.isWasmReady, 'foundry.canvas.sources.PointLightSource.prototype.testPoint', (wrapped, source, point) => {
			if (!source.shape || !isInLightReach(source, point)) {
				return false;
			}
			return source.data.walls === false || !isBlockedFromSource(source, point, 'light');
		});
		patches.addWhile(loaders.isWasmReady, 'foundry.canvas.sources.PointDarknessSource.prototype.testPoint', (wrapped, source, point) => {
			if (!source.shape || !isInDarknessReach(source, point)) {
				return false;
			}
			return source.data.walls === false || !isBlockedFromSource(source, point, 'darkness');
		});
	});
}
