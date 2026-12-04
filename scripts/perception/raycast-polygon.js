// The polygon backend of every restriction type (CONFIG.Canvas.polygonBackends). It is core's ClockwiseSweepPolygon, except:
//
// - In 3D mode a source's shape (config.source, of a drawn type, its walls on) is swept without walls or other sources' edges
//   and then cut down to the floors it lights (visualizer/cut.js), which apply every wall and region barrier, with thresholds
//   and attenuation, and the source volumes restricting it (darkness, priority lights) in 3D. Core's sweep is used when the
//   mode is off, for a polygon of no source (region shape constraints, sound fields, the source volumes' own sweeps), when
//   walls are off for the shape, and when the cut fails.
// - What the cut leaves can have holes (shadows inside the lit area) and islands (lit areas beyond a shadow): they are kept
//   on the polygon (polygonHoles.setPieces), copied by clone, constrained by applyConstraint, tested by contains, and drawn by
//   masks and meshes. So are the lit floors' drops below the source (floorDrops), which a light's mesh carries so that its
//   shaders measure distance in 3D (light-shaders.js).
// - A light drawn by grid spaces becomes the union of its lit spaces (grid-spaces.js), with or without the 3D mode.
// - Collisions are tested by the raycast (collision.js), with wall elevations, levels and region barriers, whenever the
//   WebAssembly is loaded, whatever the mode.
//
// Core's own direct uses of ClockwiseSweepPolygon (a token's movement origin and constrained test points) are left to it.

import * as logs from '../foundry/log.js';
import * as clippers from '../geometry/clipper.js';
import * as collision from './collision.js';
import * as gridSpaces from './grid-spaces.js';
import * as mode from './mode.js';
import * as cut from './visualizer/cut.js';
import * as polygonHoles from './visualizer/polygon-holes.js';

const {ClockwiseSweepPolygon} = foundry.canvas.geometry;

export class RaycastPolygon extends ClockwiseSweepPolygon {
	/** Shadows inside the main outline, or null. */
	holes = null;
	/** Lit areas beyond a shadow, each with its own holes, or null. */
	islands = null;
	/** Swept without walls and cut to the lit floors. */
	isCutByBarriers = false;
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
		this.isCutByBarriers = mode.isActive() && !!config.source && cut.TYPES_DRAWN_FROM_BARRIERS.has(type) && !cut.areWallsOff(config);
		if (this.isCutByBarriers) {
			config = {...config, type, edgeTypes: {...config.edgeTypes, wall: false, source: false}};
		}
		return super.initialize(origin, config);
	}

	// cut after core's own _compute, which also applies the radius, the angle and the boundary shapes
	_compute() {
		super._compute();
		if (this.isCutByBarriers) {
			cut.cutToLitFloors(this);
		}
		if (gridSpaces.isGridLight(this.config.source)) {
			gridSpaces.snapToGridSpaces(this);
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
		copy.floorDrops = this.floorDrops;
		copy.gridCells = this.gridCells;
		copy.gridCellKeys = this.gridCellKeys;
		return copy;
	}

	// A constrained copy (a vision source's light and field of vision, a darkness source's padded shape) keeps the pieces that
	// fall within the constraint: core intersects the main outline alone.
	applyConstraint(constraint, options = {}) {
		const constrained = super.applyConstraint(constraint, options);
		if (!this.holes && !this.islands) {
			return constrained;
		}
		// a circle around the origin: core empties the polygon for a zero radius, and leaves it be for one no smaller than its own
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

	// a point in a hole is not inside, and one in an island is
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
	// after the system's init, so a backend it set is replaced too
	Hooks.once('setup', () => {
		for (const type of CONST.EDGE_RESTRICTION_TYPES) {
			CONFIG.Canvas.polygonBackends[type] = RaycastPolygon;
		}
	});
}
