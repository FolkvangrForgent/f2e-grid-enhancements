import * as levelDocuments from '../documents/levels.js';
import * as patches from '../foundry/patch.js';
import * as raycast from '../raycast.js';
import * as collision from './collision.js';
import * as mode from './mode.js';

// While a token's drag preview has vision, the real token's vision is hidden so only the preview's shows: the visibility
// group (CONFIG.Canvas.groups.visibility), subclassed from whatever the system set.
function visibilityGroupClass(Base) {
	return class F2eCanvasVisibility extends Base {
		refreshVisibility() {
			if (!mode.isOn() || !canvas.effects.visionSources) {
				return super.refreshVisibility();
			}
			const hiddenRealSources = [];
			for (const visionSource of canvas.effects.visionSources) {
				if (visionSource.isPreview) {
					const realVisionSource = canvas.effects.visionSources.get(visionSource.sourceId.replace(/\.preview$/, ''));
					if (realVisionSource !== undefined && realVisionSource !== visionSource && !Object.hasOwn(realVisionSource, 'hasActiveLayer')) {
						Object.defineProperty(realVisionSource, 'hasActiveLayer', {value: false, configurable: true});
						hiddenRealSources.push(realVisionSource);
					}
				}
			}
			try {
				return super.refreshVisibility();
			} finally {
				for (const realVisionSource of hiddenRealSources) {
					delete realVisionSource.hasActiveLayer;
				}
			}
		}
	};
}

function detectThroughRaycast() {
	// One raycast instead of core's LOS polygon and per-level sweeps, so wall elevations, levels, surfaces and darkness count
	// all along the ray, with every core option (pf2e's hearing uses edgeDirectionMode REVERSED).
	patches.add('foundry.canvas.perception.DetectionMode._testCollision', (wrapped, DetectionMode, visionSource, test, configOrLos = {}) => {
		if (!mode.isRaycastDetection()) {
			return wrapped(visionSource, test, configOrLos);
		}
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
	Hooks.once('init', () => {
		// by the Raycast Detection setting, whatever is drawn (mode.js)
		detectThroughRaycast();
	});
	// after the system's init, so a class it set is the base
	Hooks.once('setup', () => {
		const visibility = CONFIG.Canvas.groups.visibility;
		visibility.groupClass = visibilityGroupClass(visibility.groupClass);
	});
}
