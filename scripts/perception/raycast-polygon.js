// The polygon backend of every restriction type. In 3D mode a source's shape is swept without walls or source edges and then
// cut to the floors it lights (visualizer/cut.js); core's sweep is kept for polygons of no source, walls off, or a failed cut.
// The cut can leave holes and islands, which clone, applyConstraint and contains keep. Collisions test by the raycast,
// whatever the mode.

import * as loaders from '../crate/loader.js';
import * as logs from '../foundry/log.js';
import * as clippers from '../geometry/clipper.js';
import * as collision from './collision.js';
import * as levelDocuments from '../documents/levels.js';
import * as walls from '../documents/wall.js';
import * as gridSpaces from './grid-spaces.js';
import * as mode from './mode.js';
import * as sourceReplicas from './source-replicas.js';
import * as cut from './visualizer/cut.js';
import * as polygonHoles from './visualizer/polygon-holes.js';

const {ClockwiseSweepPolygon} = foundry.canvas.geometry;

// The elevations a wall or a handed-over barrier side spans on the level (core-handoff.js); null for any other edge.
function edgeElevationRange(edge, level) {
	const object = edge.object;
	// core's wall edges carry the document
	if (object?.documentName === 'Wall') {
		const wall = object;
		return walls.wallElevationRange(walls.wallElevationOverride(wall, 'bottom'), walls.wallElevationOverride(wall, 'top'), level);
	}
	if (object?.documentName === 'RegionBehavior') {
		const {bottom, top} = object.parent.elevation;
		return {bottom: bottom ?? -Infinity, top: top ?? Infinity};
	}
	return null;
}

class RaycastPolygon extends ClockwiseSweepPolygon {
	/** Shadows inside the main outline, or null. */
	holes = null;
	/** Lit areas beyond a shadow, each with its own holes, or null. */
	islands = null;
	/** Swept without walls and cut to the lit floors. */
	isCutByBarriers = false;
	/** The edge types asked for before the cut turned walls and source edges off, for collision tests against it; or null. */
	edgeTypesBeforeCut = null;
	/** The elevation its lit floors were lit from, which a moving source may have left since (floors/index.js), or null. */
	litFromElevation = null;
	/** The lit floors' drops below the source, for meshing the light in 3D (crate/mesh-codec.js), or null. */
	floorDrops = null;
	/** A light drawn by grid spaces: its lit spaces ({distance, points}) and their offsets' keys (grid-spaces.js), or null. */
	gridCells = null;
	gridCellKeys = null;

	static create(origin, config = {}) {
		const polygon = super.create(origin, config);
		return cut.failedPolygons.has(polygon) ? ClockwiseSweepPolygon.create(origin, config) : polygon;
	}

	initialize(origin, config = {}) {
		const type = config.type ?? config.source?.constructor?.sourceType;
		// no barrier cuts a polygon whose walls are off either
		const areWallsOff = config.edgeTypes?.wall === false || config.edgeTypes?.wall?.mode === 0;
		this.isCutByBarriers = mode.isActive() && !!config.source && cut.TYPES_DRAWN_FROM_BARRIERS.has(type) && !areWallsOff;
		this.edgeTypesBeforeCut = this.isCutByBarriers ? (config.edgeTypes ?? {}) : null;
		if (this.isCutByBarriers) {
			config = {...config, type, edgeTypes: {...config.edgeTypes, wall: false, source: false}};
		}
		// a replica (source-replicas.js) cut as on its own level, not the viewed one it sits on
		if (config.source?.f2eDocument) {
			config = {...config, level: sourceReplicas.perceptionLevel(config.source)};
		}
		return super.initialize(origin, config);
	}

	// In 2D, the walls and barrier sides at the source's elevation, from its level and the levels it sees (mode.js); a wall
	// with no elevation of its own spans the level it is found on.
	_identifyEdges() {
		const elevation = this.origin.elevation ?? this.config.source?.data?.elevation;
		if (!mode.is2d() || !Number.isFinite(elevation) || !this.level) {
			return super._identifyEdges();
		}
		const scene = this.level.parent;
		const levels = [this.level, ...(levelDocuments.levelConnectedIdentifiers(this.level, false) ?? []).map(id => scene?.levels.get(id))].filter(Boolean);
		// an edge on several levels, and the scene's bounds on each, count once
		const added = new Set();
		for (const level of levels) {
			const isAtElevation = edge => {
				const range = edgeElevationRange(edge, level);
				return !range || (range.bottom <= elevation && elevation <= range.top);
			};
			const collisionTest = edge => !added.has(edge.id ?? edge) && this._testEdgeInclusion(edge, this._edgeTypes) && isAtElevation(edge);
			const matchedEdges = level.edges.getEdges(this.config.boundingBox, {includeOuterBounds: !this.useInnerBounds, includeInnerBounds: this.useInnerBounds, collisionTest});
			for (const edge of matchedEdges) {
				added.add(edge.id ?? edge);
				this.edges.add(edge.clone());
			}
		}
	}

	// cut after core's own _compute, which also applies the radius, the angle and the boundary shapes
	_compute() {
		super._compute();
		if (this.isCutByBarriers) {
			cut.cutToLitFloors(this);
		}
		if (gridSpaces.isBySpaces(this.config.source)) {
			gridSpaces.snapToGridSpaces(this);
		} else if (this.config.gridRange > 0) {
			// a vision range by grid distance (vision-range.js)
			gridSpaces.snapToGridSpaces(this, this.config.gridRange);
		}
	}

	// core works the bounds out from the main outline; islands can lie beyond it
	compute() {
		const result = super.compute();
		if (this.islands?.length) {
			this.bounds = polygonHoles.boundsWithIslands(this);
		}
		return result;
	}

	// the barriers already apply thresholds and attenuation, in 3D
	static applyThresholdAttenuation(polygon) {
		return polygon.isCutByBarriers ? polygon : super.applyThresholdAttenuation(polygon);
	}

	clone() {
		const copy = super.clone();
		copy.holes = this.holes;
		copy.islands = this.islands;
		copy.isCutByBarriers = this.isCutByBarriers;
		copy.edgeTypesBeforeCut = this.edgeTypesBeforeCut;
		copy.litFromElevation = this.litFromElevation;
		copy.floorDrops = this.floorDrops;
		copy.gridCells = this.gridCells;
		copy.gridCellKeys = this.gridCellKeys;
		return copy;
	}

	// core intersects the main outline alone
	applyConstraint(constraint, options = {}) {
		const constrained = super.applyConstraint(constraint, options);
		if (!this.holes && !this.islands) {
			return constrained;
		}
		// as core: a zero radius empties it, one no smaller than its own leaves it be
		const isCircleAroundOrigin = constraint instanceof PIXI.Circle && constraint.x === this.origin.x && constraint.y === this.origin.y;
		if (isCircleAroundOrigin && constraint.radius === 0) {
			constrained.holes = constrained.islands = null;
			return constrained;
		}
		if (isCircleAroundOrigin && this.config.radius <= constraint.radius) {
			return constrained;
		}
		const constraintPoints = constraint instanceof PIXI.Polygon ? constraint.points : constraint.toPolygon({density: options.density ?? this.config.density}).points;
		const tree = clippers.clipTree(polygonHoles.shapePaths(this), [clippers.withWinding(constraintPoints, 1)], ClipperLib.ClipType.ctIntersection);
		if (!tree) {
			return constrained;
		}
		polygonHoles.setPieces(constrained, cut.mainPieceFirst(cut.piecesFromClipperTree(tree), this.origin));
		constrained.bounds = polygonHoles.boundsWithIslands(constrained);
		return constrained;
	}

	// core intersects the main outline alone: other modules overlapping a light's shape with a token's (PF2e Visioner's lighting)
	// would light a token in a shadow and leave one beyond it dark
	intersectClipper(clipperPoints, options = {}) {
		if (!this.holes && !this.islands) {
			return super.intersectClipper(clipperPoints, options);
		}
		const {clipType = ClipperLib.ClipType.ctIntersection, scalingFactor = 1} = options;
		const toClipperPoints = flatPath => {
			const points = [];
			for (let index = 0; index < flatPath.length; index += 2) {
				points.push({X: flatPath[index] * scalingFactor, Y: flatPath[index + 1] * scalingFactor});
			}
			return points;
		};
		const clipper = new ClipperLib.Clipper();
		clipper.AddPaths(polygonHoles.shapePaths(this).map(toClipperPoints), ClipperLib.PolyType.ptSubject, true);
		clipper.AddPath(clipperPoints, ClipperLib.PolyType.ptClip, true);
		const solution = new ClipperLib.Paths();
		clipper.Execute(clipType, solution, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
		return solution;
	}

	contains(x, y) {
		if (!this.holes && !this.islands) {
			return super.contains(x, y);
		}
		const containsPoint = shape => shape.contains(x, y);
		if (super.contains(x, y) && !this.holes?.some(containsPoint)) {
			return true;
		}
		return this.islands?.some(island => polygonHoles.inPiece(island, containsPoint)) ?? false;
	}

	static testCollision(origin, destination, config = {}) {
		let result;
		try {
			result = collision.testCollision(origin, destination, config);
		} catch (error) {
			logs.warn('the raycast could not test a collision; using core', error);
		}
		return result === undefined ? super.testCollision(origin, destination, config) : result;
	}
}

export function install() {
	// after the system's init, so a backend it set is replaced too; before the canvas is made, which waits for the crate
	// (perception/index.js); core's stay if it failed
	Hooks.once('setup', () =>
		loaders.wasmReady.then(isLoaded => {
			if (isLoaded) {
				for (const type of CONST.EDGE_RESTRICTION_TYPES) {
					CONFIG.Canvas.polygonBackends[type] = RaycastPolygon;
				}
			}
		})
	);
}
