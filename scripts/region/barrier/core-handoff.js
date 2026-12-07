// Define Barrier behaviors handed to core while Enhanced Perception Mode is off or in 2D mode, so core's flat sweep sees them: sides become core
// wall edges on the region's levels, with the barrier's restrictions and direction ("in" blocks only from outside). Core's
// edges have no height. Movement is kept so sides clip move-restricted regions (templates) as walls do. Tops and bottoms reach
// core as surfaces (core-surfaces.js); this keeps both in step with the barriers.

import * as barrierDocuments from '../../documents/barriers.js';
import * as surfaceFeatures from '../../documents/surface-features.js';
import * as documentChanges from '../../documents/document-changes.js';
import * as levelDocuments from '../../documents/levels.js';
import * as logs from '../../foundry/log.js';
import * as edgeGeometry from '../../geometry/edges.js';
import * as mode from '../../perception/mode.js';
import * as coreSurfaces from './core-surfaces.js';

const EDGE_ID_PREFIX = 'f2eBarrier';
const isHandedToCore = () => mode.isHandedToCore();

const edgeIdsByScene = new WeakMap();

// As Edge#orientPoint gives it.
function sideOfEdge(ax, ay, bx, by, x, y) {
	const orientation = foundry.utils.orient2dFast({x: ax, y: ay}, {x: bx, y: by}, {x, y});
	if (orientation === 0) {
		return CONST.EDGE_DIRECTIONS.BOTH;
	}
	return orientation < 0 ? CONST.EDGE_DIRECTIONS.LEFT : CONST.EDGE_DIRECTIONS.RIGHT;
}

// The region's sides as segments, each with the core edge direction a barrier's direction gives it: core leaves an edge out
// when the origin is on its `direction` side (edgeDirectionMode NORMAL), so "in" faces the inside and "out" the outside.
// Also what Convert from Define Barrier makes walls of.
export function barrierSides(region, direction) {
	const sides = [];
	let outlineIndex = 0;
	for (const {points, isHole} of edgeGeometry.regionOutlines(region)) {
		const outline = edgeGeometry.polygonToEdges(points, isHole);
		outlineIndex++;
		if (!outline) {
			continue;
		}
		for (let offset = 0; offset < outline.length; offset += edgeGeometry.EDGE_STRIDE) {
			const [ax, ay, bx, by] = [outline[offset], outline[offset + 1], outline[offset + edgeGeometry.EDGE_END_X], outline[offset + edgeGeometry.EDGE_END_Y]];
			let edgeDirection = CONST.EDGE_DIRECTIONS.BOTH;
			if (direction !== 'both') {
				// a point a pixel outside the edge's middle, or inside for "in"
				const normalSign = direction === 'in' ? -1 : 1;
				const x = (ax + bx) / 2 + normalSign * outline[offset + edgeGeometry.EDGE_NORMAL_X];
				const y = (ay + by) / 2 + normalSign * outline[offset + edgeGeometry.EDGE_NORMAL_Y];
				edgeDirection = sideOfEdge(ax, ay, bx, by, x, y);
			}
			sides.push({a: {x: ax, y: ay}, b: {x: bx, y: by}, direction: edgeDirection, key: `${outlineIndex}.${offset / edgeGeometry.EDGE_STRIDE}`});
		}
	}
	return sides;
}

function barrierEdges(region, barrier) {
	const {senses, thresholds, attenuation} = barrier;
	const {Edge} = foundry.canvas.geometry.edges;
	const threshold = {light: thresholds.light ?? 0, darkness: thresholds.darkness ?? 0, sight: thresholds.sight ?? 0, sound: thresholds.sound ?? 0, attenuation};
	return barrierSides(region, barrier.direction).map(
		({a, b, direction, key}) => new Edge(a, b, {id: `${EDGE_ID_PREFIX}.${barrier.behavior.id}.${key}`, object: barrier.behavior, type: 'wall', direction, ...senses, threshold})
	);
}

function sceneBarrierEdgesWithLevels(scene) {
	const edgesWithLevels = [];
	for (const region of scene.regions) {
		const {bottom, top} = region.elevation;
		// a flat region has no sides
		if (!((top ?? Infinity) > (bottom ?? -Infinity))) {
			continue;
		}
		const roof = barrierDocuments.regionRoof(region);
		for (const barrier of barrierDocuments.regionBarriers(region, scene.dimensions.distancePixels)) {
			if (!barrierDocuments.blocksAtSides(region, barrier, roof) || !Object.values(barrier.senses).some(Boolean)) {
				continue;
			}
			const levels = scene.levels.filter(level => region.includedInLevel(level));
			if (!levels.length) {
				continue;
			}
			for (const edge of barrierEdges(region, barrier)) {
				edgesWithLevels.push({edge, levels});
			}
		}
	}
	return edgesWithLevels;
}

// None while the setting is on. Returns whether any were removed or added.
function replaceSceneBarrierEdges(scene) {
	if (!scene.initializedEdges) {
		return false;
	}
	let changed = false;
	for (const id of edgeIdsByScene.get(scene) ?? []) {
		for (const level of scene.levels) {
			changed = level.edges.delete(id) || changed;
		}
	}
	const addedIds = [];
	if (isHandedToCore()) {
		for (const {edge, levels} of sceneBarrierEdgesWithLevels(scene)) {
			for (const level of levels) {
				level.edges.set(edge.id, edge);
			}
			addedIds.push(edge.id);
		}
	}
	edgeIdsByScene.set(scene, addedIds);
	return changed || addedIds.length > 0;
}

const handedSurfaceCountsByScene = new WeakMap();

// Region shape constraints follow edge changes, as for walls (Wall#_onEdgeChange).
function handBarriersToCore(scene, {refresh = true} = {}) {
	if (!scene) {
		return;
	}
	scene._invalidateSurfaces();
	const edgesChanged = replaceSceneBarrierEdges(scene);
	const hadSurfaces = (handedSurfaceCountsByScene.get(scene) ?? 0) > 0;
	const surfaceCount = coreSurfaces.barrierSurfaces(scene).length;
	handedSurfaceCountsByScene.set(scene, surfaceCount);
	if (!refresh) {
		return;
	}
	if (edgesChanged) {
		for (const level of scene.levels) {
			level.updateRegionShapeConstraints();
		}
		// for what else measures against edges (system/f2e/: the system's measured areas)
		Hooks.callAll('f2eGridEnhancements.barrierEdgesChanged', scene);
	}
	if (!(edgesChanged || hadSurfaces || surfaceCount) || !canvas?.ready || scene !== canvas.scene) {
		return;
	}
	// occlusion and culling follow the surfaces whatever the setting; the sources only use them while barriers are handed over
	canvas.perception.update({refreshOccludedSurfaces: true, refreshVision: true});
	if (isHandedToCore()) {
		mode.reinitializeSources();
		canvas.tokens.recalculatePlannedMovementPaths();
	}
}

// Several changes at once (a region with its behaviors) are handled once; a scene that fails is not retried.
const pendingScenes = new Set();
const handPendingScenesToCore = foundry.utils.debounce(() => {
	const scenes = [...pendingScenes];
	pendingScenes.clear();
	for (const scene of scenes) {
		try {
			handBarriersToCore(scene);
		} catch (error) {
			logs.error(`could not hand barriers to core for scene ${scene.id}`, error);
		}
	}
}, 0);
const queueScene = scene => {
	if (!scene) {
		return;
	}
	pendingScenes.add(scene);
	handPendingScenesToCore();
};

function resyncOnChanges() {
	// core clears every level's edges and adds its own back; ours go back too
	Hooks.on('initializeEdges', scene => handBarriersToCore(scene, {refresh: false}));
	documentChanges.listenToBarrierRegions(
		behavior => barrierDocuments.isDefineBarrier(behavior) || surfaceFeatures.isSurfaceFeatureBehavior(behavior),
		region => queueScene(levelDocuments.sceneOf(region))
	);
	// a grid change moves grid-shaped outlines and changes the pixels a threshold's distance is, without core resetting edges
	// a level's visibility decides on which levels barrier surfaces count
	documentChanges.listenToDocuments(({documentName, scene, changes}) => {
		if ((documentName === 'Scene' && ('grid' in changes || 'levels' in changes)) || documentName === 'Level') {
			queueScene(scene);
		}
	});
}

export function install() {
	coreSurfaces.install();
	Hooks.once('init', resyncOnChanges);
	// every scene, since core sets up a scene's edges only once
	mode.onChange(() => {
		for (const scene of game.scenes) {
			queueScene(scene);
		}
	});
}
