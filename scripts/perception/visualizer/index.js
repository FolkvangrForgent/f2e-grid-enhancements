// Core makes a source's shape with PointSourcePolygon.create: a clockwise sweep from the source (walls, other sources' edges,
// the scene's bounds, the radius and the angle), then threshold attenuation, then the elevated surface exposure. Here the sweep
// is made without walls, and its result is cut down to the lit floors, which already apply every wall and region barrier with
// its thresholds and attenuation (core's attenuation is skipped for it). What is left can have holes (shadows inside the lit
// area) and islands (lit areas beyond a shadow): they are kept on the polygon (setPieces), copied when core constrains it to a
// smaller radius, tested by contains, and drawn by masks and meshes (drawMasksWithHolesAndIslands, meshSourcesWithHolesAndIslands).

import {isWasmReady, wasmReady} from '../../crate/loader.js';
import {isDefineBarrier} from '../../documents/barriers.js';
import {listenToBarrierRegions, listenToDocuments} from '../../documents/document-changes.js';
import * as patch from '../../foundry/patch.js';
import * as setting from '../../foundry/setting.js';
import {clipTree, withWinding} from '../../geometry/clipper.js';
import {floorsWasm, startFloorsWorkers} from '../floors/workers.js';
import {areWallsOff, CUT_BY_BARRIERS_CONFIG_KEY, cutToLitFloors, mainPieceFirst, piecesFromClipperTree, TYPES_DRAWN_FROM_BARRIERS} from './cut.js';
import {meshSourcesWithHolesAndIslands} from './mesh.js';
import {addEdgesForHolesAndIslands, boundsWithIslands, drawMasksWithHolesAndIslands, inPiece, setPieces, shapePaths} from './polygon-holes.js';

function drawSourcePolygonsFromBarriers() {
	// A source's shape (config.source, of a drawn type) is swept without walls or other sources' edges and cut by barriers instead,
	// the source volumes restricting it (darkness, priority lights) occluding it in 3D there; core's sweep is used when the setting
	// is off, when walls are off for the shape, or when the cut fails.
	patch.add('foundry.canvas.geometry.PointSourcePolygon.create', (wrapped, polygonClass, origin, config = {}) => {
		const type = config.type ?? config.source?.constructor?.sourceType;
		if (!setting.get('general.visualization.realistic-perception') || !isWasmReady() || !config.source || !TYPES_DRAWN_FROM_BARRIERS.has(type) || areWallsOff(config)) return wrapped(origin, config);
		const polygon = wrapped(origin, {...config, type, edgeTypes: {...config.edgeTypes, wall: false, source: false}, [CUT_BY_BARRIERS_CONFIG_KEY]: true});
		return polygon.f2eGridEnhancementsFailed ? wrapped(origin, config) : polygon;
	});

	// cut after core's own _compute, which also applies the radius, the angle and the boundary shapes
	patch.add('foundry.canvas.geometry.ClockwiseSweepPolygon.prototype._compute', (wrapped, polygon, ...args) => {
		const result = wrapped(...args);
		if (polygon.config?.[CUT_BY_BARRIERS_CONFIG_KEY]) cutToLitFloors(polygon);
		return result;
	});

	// core works the bounds out from the main outline; islands can lie beyond it
	patch.add('foundry.canvas.geometry.PointSourcePolygon.prototype.compute', (wrapped, polygon, ...args) => {
		const result = wrapped(...args);
		if (polygon.islands?.length) polygon.bounds = boundsWithIslands(polygon);
		return result;
	});

	// the barriers already apply thresholds and attenuation, in 3D
	patch.add('foundry.canvas.geometry.PointSourcePolygon.applyThresholdAttenuation', (wrapped, polygonClass, polygon) => {
		if (polygon.config?.[CUT_BY_BARRIERS_CONFIG_KEY]) return polygon;
		return wrapped(polygon);
	});

	// A constrained copy (a vision source's light and field of vision, a darkness source's padded shape) keeps the pieces: core
	// intersects the main outline alone.
	patch.add('foundry.canvas.geometry.PointSourcePolygon.prototype.applyConstraint', (wrapped, polygon, constraint, options = {}) => {
		const constrained = wrapped(constraint, options);
		if ((!polygon.holes && !polygon.islands) || !constrained.points.length) return constrained;
		const constraintPoints = constraint instanceof PIXI.Polygon ? constraint.points : constraint.toPolygon({density: options.density ?? polygon.config.density}).points;
		const tree = clipTree(shapePaths(polygon), [withWinding(constraintPoints, 1)], ClipperLib.ClipType.ctIntersection);
		if (!tree) return constrained;
		setPieces(constrained, mainPieceFirst(piecesFromClipperTree(tree), polygon.origin));
		constrained.bounds = boundsWithIslands(constrained);
		return constrained;
	});

	// copies keep the pieces (core copies the main outline)
	patch.add('foundry.canvas.geometry.PointSourcePolygon.prototype.clone', (wrapped, polygon, ...args) => {
		const copy = wrapped(...args);
		copy.holes = polygon.holes ?? null;
		copy.islands = polygon.islands ?? null;
		return copy;
	});

	// a point in a hole is not inside, and one in an island is
	patch.add('foundry.canvas.geometry.PointSourcePolygon.prototype.contains', (wrapped, polygon, x, y) => {
		if (!polygon.holes && !polygon.islands) return wrapped(x, y);
		const containsPoint = shape => shape.contains(x, y);
		if (wrapped(x, y) && !polygon.holes?.some(containsPoint)) return true;
		return polygon.islands?.some(island => inPiece(island, containsPoint)) ?? false;
	});
}

// Sources are drawn from walls, regions and levels, so their shapes are made again when those change in ways core does not
// already redraw for: a wall's height, a level, and regions with barriers (core's surfaces or Define Barriers) changing where
// they are or what they do. Other regions draw nothing.
const isDrawnBarrierBehavior = behavior => isDefineBarrier(behavior) || behavior.system instanceof foundry.data.regionBehaviors.DefineSurfaceRegionBehaviorType;

function reinitializeSourcesOnBarrierChanges() {
	const reinitializeSources = () => {
		if (!canvas?.ready || !setting.get('general.visualization.realistic-perception')) return;
		canvas.perception.update({initializeVision: true, initializeLighting: true, initializeSounds: true});
	};
	listenToDocuments(({documentName, event, changes}) => {
		const isWallHeightChange = documentName === 'Wall' && event === 'update' && foundry.utils.hasProperty(changes, 'flags.f2e-grid-enhancements');
		if (isWallHeightChange || documentName === 'Level') reinitializeSources();
	});
	listenToBarrierRegions(isDrawnBarrierBehavior, reinitializeSources);
}

// vision.js and the core hand-off read it too.
function registerRealisticPerceptionSetting() {
	setting.register(
		'general.visualization.realistic-perception',
		new foundry.data.fields.BooleanField({
			required: true,
			persisted: true,
			nullable: false,
			initial: true
		})
	);
	// the visualizer and perception check the setting when they run, so recomputing perception is enough to switch them on or off
	setting.listen('general.visualization.realistic-perception', () => {
		if (!canvas?.ready) return;
		canvas.perception.update({initializeVision: true, initializeLighting: true, initializeSounds: true});
	});
}

export function install() {
	Hooks.once('init', () => {
		registerRealisticPerceptionSetting();
		// on the main thread alone if the workers cannot start
		wasmReady
			.then(loaded => loaded && startFloorsWorkers())
			.then(started => {
				floorsWasm.workers = !!started;
			});
		drawSourcePolygonsFromBarriers();
		addEdgesForHolesAndIslands();
		drawMasksWithHolesAndIslands();
		meshSourcesWithHolesAndIslands();
		reinitializeSourcesOnBarrierChanges();
	});
}
