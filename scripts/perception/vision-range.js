// A vision source's range: a sphere of its radius, measured to the floors it sees, or core's cylinder, by the Detection Shape
// and Perception Shape settings (mode.js). Detection's range test follows it in every mode; the drawn range (the vision and
// light-perception polygons) only when drawn in 3D, its line of sight keeping no range so lit areas show at any distance.

import * as patches from '../foundry/patch.js';
import * as mode from './mode.js';

// The line of sight constrained to `radius` pixels in 3D, cut by the barriers as the line of sight is; null to leave it to
// core (its line of sight not cut by barriers, as without 3D mode). The line of sight itself when it reaches no farther.
// role: which of the source's polygons it is ('vision' or 'light'), each its own in the floor cut's queue.
export function rangePolygon(source, radius, role) {
	const los = source.los;
	if (!los?.isCutByBarriers) {
		return null;
	}
	if (!(radius < los.config.radius)) {
		return los;
	}
	// a cylinder is core's constraint of the line of sight to the radius in plan
	if (!mode.isSphericalVision()) {
		return null;
	}
	const config = {...source._getPolygonConfiguration(), radius, sphereRadius: radius, rangeRole: role};
	return CONFIG.Canvas.polygonBackends.sight.create(los.origin, config);
}

// DetectionMode#_testRange: core's is a cylinder (in plan, and within the range up or down).
function testRange(wrapped, _detectionMode, visionSource, detectionMode, target, test) {
	if (!mode.isSphericalDetection()) {
		return wrapped(visionSource, detectionMode, target, test);
	}
	const range = detectionMode.range;
	if (range <= 0) {
		return false;
	}
	if (range === Infinity) {
		return true;
	}
	const radius = visionSource.object.getLightRadius(range);
	const {x, y, elevation = 0} = visionSource.data;
	const point = test.point;
	const pointElevation = point.elevation ?? elevation;
	const dz = (pointElevation - elevation) * canvas.dimensions.distancePixels;
	return Math.hypot(point.x - x, point.y - y, dz) <= radius + 1e-8;
}

export function install() {
	patches.add('foundry.canvas.perception.DetectionMode.prototype._testRange', testRange);
}
