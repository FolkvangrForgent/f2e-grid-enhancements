// A vision source's range: a sphere of its radius, or core's cylinder, by the Detection Shape and Perception Shape settings
// (mode.js); or with the scene's Vision by Grid Distance option (drawn in 3D only) the grid's own measure, elevation
// included (a stack of octagons for alternating diagonals, a cube for equidistant ones), seen by grid spaces, cut by walls,
// as Light by Grid Distance lights light them (grid-spaces.js). Detection's range test follows it in every mode; the drawn range (the vision and light-perception
// polygons) only when drawn in 3D, its line of sight keeping no range so lit areas show at any distance.

import * as constants from '../constants.js';
import * as patches from '../foundry/patch.js';
import * as gridSpaces from './grid-spaces.js';
import * as mode from './mode.js';

export const SCENE_FLAG = 'vision-grid-distance';

export const isGridVision = scene => mode.isActive() && !!scene?.getFlag(constants.MODULE_ID, SCENE_FLAG) && !scene.grid.isGridless;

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
	const scene = source.level?.parent ?? canvas.scene;
	const gridRange = isGridVision(scene) ? radius : null;
	// a cylinder is core's constraint of the line of sight to the radius in plan
	if (!gridRange && !mode.isSphericalVision()) {
		return null;
	}
	// a grid's measure reaches past the sphere, to the far corners of the spaces in range (grid-spaces.js); its spaces are
	// kept by grid distance (raycast-polygon.js)
	const reach = gridRange ? gridSpaces.sweepRadius(radius, scene.grid) : radius;
	const config = {...source._getPolygonConfiguration(), radius: reach, sphereRadius: reach, gridRange, rangeRole: role};
	return CONFIG.Canvas.polygonBackends.sight.create(los.origin, config);
}

// DetectionMode#_testRange: core's is a cylinder (in plan, and within the range up or down).
function testRange(wrapped, _detectionMode, visionSource, detectionMode, target, test) {
	const scene = visionSource.level?.parent ?? canvas.scene;
	const isGrid = isGridVision(scene) && scene === canvas.scene;
	if (!isGrid && !mode.isSphericalDetection()) {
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
	if (isGrid) {
		// by the centre of the point's space, as the drawn range keeps spaces
		const center = canvas.grid.getCenterPoint(point);
		const distance = canvas.grid.measurePath([
			{x, y, elevation},
			{x: center.x, y: center.y, elevation: pointElevation}
		]).distance;
		return distance * canvas.dimensions.distancePixels <= radius + 1e-8;
	}
	const dz = (pointElevation - elevation) * canvas.dimensions.distancePixels;
	return Math.hypot(point.x - x, point.y - y, dz) <= radius + 1e-8;
}

// The option is no source data: the vision sources are made again for it.
function onSceneUpdate(scene, changes) {
	if (scene === canvas?.scene && foundry.utils.hasProperty(changes, `flags.${constants.MODULE_ID}.${SCENE_FLAG}`)) {
		mode.reinitializeSources();
		canvas.perception.update({initializeVision: true});
	}
}

export function install() {
	patches.add('foundry.canvas.perception.DetectionMode.prototype._testRange', testRange);
	Hooks.on('updateScene', onSceneUpdate);
}
