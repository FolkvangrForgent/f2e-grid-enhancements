// Core makes a source's shape with PointSourcePolygon.create: a clockwise sweep from the source (walls, other sources' edges,
// the scene's bounds, the radius and the angle), then threshold attenuation, then the elevated surface exposure. Here the sweep
// is made without walls, and its result is cut down to the lit floors, which already apply every wall and region barrier with
// its thresholds and attenuation (core's attenuation is skipped for it). What is left can have holes (shadows inside the lit
// area) and islands (lit areas beyond a shadow): they are kept on the polygon (setPieces), copied when core constrains it to a
// smaller radius, tested by contains, and drawn by masks and meshes (drawMasksWithHolesAndIslands, meshSourcesWithHolesAndIslands).

import * as loaders from '../../crate/loader.js';
import * as barrierDocuments from '../../documents/barriers.js';
import * as documentChanges from '../../documents/document-changes.js';
import * as patches from '../../foundry/patch.js';
import * as clippers from '../../geometry/clipper.js';
import * as workers from '../floors/workers.js';
import * as cut from './cut.js';
import * as mesh from './mesh.js';
import * as polygonHoles from './polygon-holes.js';
import * as barrierRedraw from '../barrier-redraw.js';
import * as mode from '../mode.js';

function drawSourcePolygonsFromBarriers() {
	// A source's shape (config.source, of a drawn type) is swept without walls or other sources' edges and cut by barriers instead,
	// the source volumes restricting it (darkness, priority lights) occluding it in 3D there; core's sweep is used when the setting
	// is off, when walls are off for the shape, or when the cut fails.
	patches.add('foundry.canvas.geometry.PointSourcePolygon.create', (wrapped, polygonClass, origin, config = {}) => {
		const type = config.type ?? config.source?.constructor?.sourceType;
		if (!mode.isActive() || !config.source || !cut.TYPES_DRAWN_FROM_BARRIERS.has(type) || cut.areWallsOff(config)) {
			return wrapped(origin, config);
		}
		const polygon = wrapped(origin, {...config, type, edgeTypes: {...config.edgeTypes, wall: false, source: false}, [cut.CUT_BY_BARRIERS_CONFIG_KEY]: true});
		return cut.failedPolygons.has(polygon) ? wrapped(origin, config) : polygon;
	});

	// cut after core's own _compute, which also applies the radius, the angle and the boundary shapes
	patches.add('foundry.canvas.geometry.ClockwiseSweepPolygon.prototype._compute', (wrapped, polygon, ...args) => {
		const result = wrapped(...args);
		if (polygon.config?.[cut.CUT_BY_BARRIERS_CONFIG_KEY]) {
			cut.cutToLitFloors(polygon);
		}
		return result;
	});

	// core works the bounds out from the main outline; islands can lie beyond it
	patches.add('foundry.canvas.geometry.PointSourcePolygon.prototype.compute', (wrapped, polygon, ...args) => {
		const result = wrapped(...args);
		if (polygon.islands?.length) {
			polygon.bounds = polygonHoles.boundsWithIslands(polygon);
		}
		return result;
	});

	// the barriers already apply thresholds and attenuation, in 3D
	patches.add('foundry.canvas.geometry.PointSourcePolygon.applyThresholdAttenuation', (wrapped, polygonClass, polygon) => {
		if (polygon.config?.[cut.CUT_BY_BARRIERS_CONFIG_KEY]) {
			return polygon;
		}
		return wrapped(polygon);
	});

	// A constrained copy (a vision source's light and field of vision, a darkness source's padded shape) keeps the pieces: core
	// intersects the main outline alone.
	patches.add('foundry.canvas.geometry.PointSourcePolygon.prototype.applyConstraint', (wrapped, polygon, constraint, options = {}) => {
		const constrained = wrapped(constraint, options);
		if ((!polygon.holes && !polygon.islands) || !constrained.points.length) {
			return constrained;
		}
		const constraintPoints = constraint instanceof PIXI.Polygon ? constraint.points : constraint.toPolygon({density: options.density ?? polygon.config.density}).points;
		const tree = clippers.clipTree(polygonHoles.shapePaths(polygon), [clippers.withWinding(constraintPoints, 1)], ClipperLib.ClipType.ctIntersection);
		if (!tree) {
			return constrained;
		}
		polygonHoles.setPieces(constrained, cut.mainPieceFirst(cut.piecesFromClipperTree(tree), polygon.origin));
		constrained.bounds = polygonHoles.boundsWithIslands(constrained);
		return constrained;
	});

	// copies keep the pieces (core copies the main outline) and the mark of being drawn from barriers
	patches.add('foundry.canvas.geometry.PointSourcePolygon.prototype.clone', (wrapped, polygon, ...args) => {
		const copy = wrapped(...args);
		copy.holes = polygon.holes ?? null;
		copy.islands = polygon.islands ?? null;
		if (polygon.config?.[cut.CUT_BY_BARRIERS_CONFIG_KEY]) {
			copy.config[cut.CUT_BY_BARRIERS_CONFIG_KEY] = true;
		}
		return copy;
	});

	// a point in a hole is not inside, and one in an island is
	patches.add('foundry.canvas.geometry.PointSourcePolygon.prototype.contains', (wrapped, polygon, x, y) => {
		if (!polygon.holes && !polygon.islands) {
			return wrapped(x, y);
		}
		const containsPoint = shape => shape.contains(x, y);
		if (wrapped(x, y) && !polygon.holes?.some(containsPoint)) {
			return true;
		}
		return polygon.islands?.some(island => polygonHoles.inPiece(island, containsPoint)) ?? false;
	});
}

// Sources are drawn from walls, regions and levels, so their shapes are made again when those change in ways core does not
// already redraw for: a wall's height, a level, and regions with barriers (core's surfaces or Define Barriers) changing where
// they are or what they do. Other regions draw nothing. A wall or region redraws only the sources reaching it; a level, all.
const isDrawnBarrierBehavior = behavior => barrierDocuments.isDefineBarrier(behavior) || behavior.system instanceof foundry.data.regionBehaviors.DefineSurfaceRegionBehaviorType;
const EVERY_SENSE = {lighting: true, vision: true, sounds: true};

function reinitializeSourcesOnBarrierChanges() {
	const isOnViewedScene = scene => mode.isOn() && globalThis.canvas?.ready && scene === canvas.scene;
	Hooks.on('canvasReady', () => barrierRedraw.rememberRegionBounds(canvas.scene));
	documentChanges.listenToDocuments(({documentName, event, document, scene, changes}) => {
		if (!isOnViewedScene(scene)) {
			return;
		}
		if (documentName === 'Level') {
			mode.reinitializeSources();
		} else if (documentName === 'Wall' && event === 'update' && foundry.utils.hasProperty(changes, 'flags.f2e-grid-enhancements')) {
			barrierRedraw.redrawSourcesNear([barrierRedraw.wallBounds(document)], EVERY_SENSE);
		}
	});
	documentChanges.listenToBarrierRegions(isDrawnBarrierBehavior, region => {
		if (isOnViewedScene(region.parent)) {
			barrierRedraw.redrawSourcesNear(barrierRedraw.regionBounds(region), EVERY_SENSE);
		}
	});
}

export function install() {
	Hooks.once('init', () => {
		// on the main thread alone if the workers cannot start
		loaders.wasmReady
			.then(loaded => loaded && workers.startFloorsWorkers())
			.then(started => {
				workers.floorsWasm.workers = !!started;
			});
		drawSourcePolygonsFromBarriers();
		polygonHoles.addEdgesForHolesAndIslands();
		polygonHoles.drawMasksWithHolesAndIslands();
		mesh.meshSourcesWithHolesAndIslands();
		reinitializeSourcesOnBarrierChanges();
	});
}
