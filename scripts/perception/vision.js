import * as loaders from '../crate/loader.js';
import * as levelDocuments from '../documents/levels.js';
import * as patches from '../foundry/patch.js';
import * as raycast from '../raycast/index.js';
import * as barrierRedraw from './barrier-redraw.js';
import * as collision from './collision.js';
import * as mode from './mode.js';

function reinitializeSourcesOnWallChanges() {
	// In 3D mode only the sources whose shapes reach the wall are initialized again, on the viewed level and those visible from
	// it (core initializes every one, and vision only for the viewed level's walls, while vision here includes walls from
	// connected levels). Otherwise core's, with vision initialized for connected levels' walls too.
	patches.add('CONFIG.Wall.documentClass.prototype._onEdgeChange', (wrapped, wall, level, newEdge, priorEdge, changedTypes) => {
		if (!mode.isActive()) {
			const result = wrapped(level, newEdge, priorEdge, changedTypes);
			if (mode.isOn() && changedTypes.has('sight') && level.isVisible && !level.isView) {
				canvas.perception.update({initializeVision: true});
			}
			return result;
		}
		const result = barrierRedraw.withoutInitializingEverySource(() => wrapped(level, newEdge, priorEdge, changedTypes));
		if (level.isView || level.isVisible) {
			const rectangles = [newEdge, priorEdge].filter(Boolean).map(barrierRedraw.edgeBounds);
			barrierRedraw.redrawSourcesNear(rectangles, {
				lighting: changedTypes.has('light') || changedTypes.has('darkness'),
				vision: changedTypes.has('sight'),
				sounds: changedTypes.has('sound')
			});
		}
		return result;
	});
}

// While a token's drag preview has vision, the real token's vision is hidden so only the preview's shows.
function hideRealVisionDuringDragPreview() {
	patches.addWhile(mode.isOn, 'foundry.canvas.groups.CanvasVisibility.prototype.refreshVisibility', (wrapped, visibility, ...args) => {
		const hiddenRealSources = [];
		if (canvas.effects.visionSources) {
			for (const visionSource of canvas.effects.visionSources) {
				if (visionSource.isPreview) {
					const realVisionSource = canvas.effects.visionSources.get(visionSource.sourceId.replace(/\.preview$/, ''));
					if (realVisionSource !== undefined && realVisionSource !== visionSource && !Object.hasOwn(realVisionSource, 'hasActiveLayer')) {
						Object.defineProperty(realVisionSource, 'hasActiveLayer', {value: false, configurable: true});
						hiddenRealSources.push(realVisionSource);
					}
				}
			}
		}
		try {
			return wrapped(...args);
		} finally {
			for (const realVisionSource of hiddenRealSources) {
				delete realVisionSource.hasActiveLayer;
			}
		}
	});
}

function detectThroughRaycast() {
	// Core tests the point against the LOS polygon and the
	// surfaces of the viewer's level, then sweeps the stretch of the ray in the target's level; this casts one raycast
	// instead, so wall heights, levels, region surfaces and darkness sources count all along the ray, as for sound and
	// auras. Every core configuration is handled: one-way walls by edgeDirectionMode (pf2e's hearing uses REVERSED),
	// thresholds by useThreshold, and walls and darkness sources by edgeTypes and priority.
	patches.addWhile(loaders.isWasmReady, 'foundry.canvas.perception.DetectionMode._testCollision', (wrapped, DetectionMode, visionSource, test, configOrLos = {}) => {
		const los = configOrLos instanceof foundry.canvas.geometry.PointSourcePolygon ? configOrLos : null;
		const config = los?.config ?? configOrLos;
		const {origin, level} = visionSource;
		const destination = test.point;
		// Limited vision angle. Core skips this when given the LOS polygon (its containment test covers the angle); the
		// polygon is not used here, so it is always tested. Points within the external radius are never outside it.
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
		if (collision.boundaryCollision(scene, origin, destination, {type, edgeTypes: config.edgeTypes})) {
			return true;
		}
		// core sets the polygon's priority from the source (DetectionMode.#testCollision); source edges below it don't count
		const priority = config.priority ?? visionSource.priority ?? 0;
		const wallInclusion = collision.edgeTypeInclusion(config.edgeTypes?.wall, -Infinity);
		const sourceInclusion = collision.edgeTypeInclusion(config.edgeTypes?.source, priority);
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
		reinitializeSourcesOnWallChanges();
		hideRealVisionDuringDragPreview();
		// not tied to the visualization setting, like sound
		detectThroughRaycast();
	});
}
