import * as levelDocuments from '../documents/levels.js';
import * as patches from '../foundry/patch.js';
import * as raycast from '../raycast.js';
import * as collision from './collision.js';

function detectThroughRaycast() {
	// One raycast instead of core's LOS polygon and per-level sweeps, so wall elevations, levels, surfaces and darkness count
	// all along the ray, with every core option (pf2e's hearing uses edgeDirectionMode REVERSED).
	patches.add('foundry.canvas.perception.DetectionMode._testCollision', (_wrapped, DetectionMode, visionSource, test, configOrLos = {}) => {
		const los = configOrLos instanceof foundry.canvas.geometry.PointSourcePolygon ? configOrLos : null;
		const config = los?.config ?? configOrLos;
		// a line of sight cut to the barriers was swept with walls and source edges off; the ray still meets them
		const edgeTypes = los?.edgeTypesBeforeCut ?? config.edgeTypes;
		const {origin, level} = visionSource;
		const destination = test.point;
		// core leaves the angle to the LOS polygon, which is not used here
		const {angle = 360, rotation = 0, externalRadius = 0} = config;
		if (angle < 360) {
			const dx = destination.x - origin.x;
			const dy = destination.y - origin.y;
			if (dx * dx + dy * dy > externalRadius * externalRadius) {
				if (angle <= 0) {
					return true;
				}
				const fieldStart = rotation + 90 - angle / 2;
				const pointAngle = Math.toDegrees(Math.atan2(dy, dx));
				if ((((pointAngle - fieldStart) % 360) + 360) % 360 > angle) {
					return true;
				}
			}
		}
		// the viewer's level, the levels it sees, and the target's level
		const activeLevels = levelDocuments.levelConnectedIdentifiers(level, true);
		if (activeLevels && test.level) {
			activeLevels.push(test.level.id);
		}
		const type = config.type ?? visionSource.constructor.sourceType;
		const scene = level?.parent ?? canvas.scene;
		// the scene's boundaries, which core's LOS polygon and backend collision include
		if (collision.boundaryCollision(scene, origin, destination, {type, edgeTypes})) {
			return true;
		}
		// core sets the polygon's priority from the source (DetectionMode.#testCollision); source edges below it don't count
		const priority = config.priority ?? visionSource.priority ?? 0;
		const wallInclusion = collision.edgeTypeInclusion(edgeTypes?.wall, -Infinity);
		const sourceInclusion = collision.edgeTypeInclusion(edgeTypes?.source, priority);
		const blocker = raycast.firstBlock(scene, origin, destination, {
			edgeRestrictionType: type,
			edgeDirectionMode: config.edgeDirectionMode ?? CONST.EDGE_DIRECTION_MODES.NORMAL,
			activeLevels,
			externalRadius,
			radius: config.radius,
			useThreshold: config.useThreshold ?? false,
			sources: sourceInclusion.included,
			priority: sourceInclusion.priority ?? priority,
			hits: {walls: wallInclusion.included}
		});
		return blocker !== null;
	});
}

export function install() {
	Hooks.once('init', detectThroughRaycast);
}
