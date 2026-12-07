//! The stored scenes, uploaded in parts (static, tokens, source volumes, door states; ffi/scene.rs). Documents are numbered
//! by JavaScript; results name them by number.

pub mod bvh;
pub mod levels;
pub mod roof;

pub use levels::ActiveLevels;

use crate::barrier::seen::SeenBarrier;
use crate::geometry::{Path, Plane};
use bvh::Bvh;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

/// Restriction types in core's order (CONST.EDGE_RESTRICTION_TYPES), which bit masks follow.
pub const TYPE_COUNT: usize = 5;
/// Primitive mask bits 0-4 are the restriction types; 5-7 the region primitives, so a mask fits a u8.
pub const REGION_SIDE_MASK: u8 = 1 << 5;
pub const REGION_FACE_MASK: u8 = 1 << 6;
/// A ray can cross a sloped face without climbing, so every ray walks them.
pub const REGION_SLOPE_MASK: u8 = 1 << 7;
pub const UNIFORM_MASK: u8 = 1;

/// CONST.EDGE_SENSE_TYPES
pub const SENSE_NONE: u8 = 0;
pub const SENSE_LIMITED: u8 = 10;
pub const SENSE_NORMAL: u8 = 20;
pub const SENSE_PROXIMITY: u8 = 30;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum BarrierDirection {
	Both,
	In,
	Out,
}

/// A Define Barrier behavior's restrictions (documents/barriers.js regionBarriers). Thresholds are pixels, 0 for none.
pub struct Barrier {
	pub behavior: i32,
	pub senses: [u8; TYPE_COUNT],
	pub thresholds: [f64; TYPE_COUNT],
	pub attenuation: bool,
	pub direction: BarrierDirection,
}

pub struct RoofPiece {
	pub plane: Plane,
	/// min_x, min_y, max_x, max_y
	pub bounds: [f64; 4],
	pub edges: Vec<f64>,
	pub paths: Vec<Path>,
}

/// A region's roofed top (geometry/roof.js): the lowest of its planes when convex (never below `floor`), else the plane of
/// the piece a point is in.
pub struct Roof {
	pub is_lowest: bool,
	pub floor: f64,
	pub planes: Vec<Plane>,
	pub pieces: Vec<RoofPiece>,
	/// the piece found last, tried first: points asked one after another mostly fall in the same one
	pub last_piece: Cell<usize>,
}

pub struct ElevationRange {
	/// -1 for a wall on no level
	pub level_index: i32,
	pub bottom: f64,
	pub top: f64,
}

pub struct Wall {
	pub document: i32,
	pub is_door: bool,
	/// read live in JavaScript before; set by scene_set_door_open
	pub is_open: bool,
	pub senses: [u8; TYPE_COUNT],
	pub limited_types: u8,
	pub level_indexes: Vec<i32>,
	pub elevation_ranges: Vec<ElevationRange>,
	pub start: [f64; 2],
	pub end: [f64; 2],
	pub normal: [f64; 2],
	/// its edge's CONST.EDGE_DIRECTIONS: 0 both, 1 left, 2 right
	pub edge_direction: u8,
	/// its edge's thresholds in pixels, 0 for none
	pub thresholds: [f64; TYPE_COUNT],
	pub attenuation: bool,
}

/// A run of a region's outline edges (flat: startX, startY, endX, endY, normalX, normalY), standing from bottom to top (or its roof).
pub struct RegionSide {
	pub document: i32,
	pub bottom: f64,
	pub top: f64,
	pub top_inclusive: bool,
	pub level_indexes: Vec<i32>,
	pub barriers: Vec<usize>,
	pub roof: Option<usize>,
	pub edges: Vec<f64>,
}

pub struct Surface {
	pub types: u8,
	pub behavior: i32,
}

/// A region's bottom or top face, or one piece of a roofed top (with its plane).
pub struct RegionFace {
	pub document: i32,
	pub elevation: f64,
	pub is_top: bool,
	pub bottom: f64,
	pub top: f64,
	pub top_inclusive: bool,
	pub level_indexes: Vec<i32>,
	pub surfaces: Vec<Surface>,
	pub barriers: Vec<usize>,
	pub plane: Option<Plane>,
	pub is_shown: bool,
	pub is_convex_solid: bool,
	pub edges: Vec<f64>,
	/// a roof piece's paths
	pub paths: Vec<Path>,
}

pub enum Primitive {
	Wall(Wall),
	Side(RegionSide),
	Face(RegionFace),
}

/// A region's inside, for which regions hold a point.
pub struct RegionVolume {
	pub document: i32,
	pub bounds: [f64; 6],
	pub bottom: f64,
	pub top: f64,
	pub top_inclusive: bool,
	pub level_indexes: Vec<i32>,
	pub roof: Option<usize>,
	pub edges: Vec<f64>,
}

pub struct Ellipsoid {
	pub center: [f64; 3],
	pub radius: [f64; 3],
}

/// A prism from bottom to top over its footprint's edges, or an ellipsoid.
pub struct Token {
	pub document: i32,
	/// read live in JavaScript before; -1 when its level is unknown (then on every level)
	pub level_index: i32,
	pub bottom: f64,
	pub top: f64,
	pub ellipsoid: Option<Ellipsoid>,
	pub edges: Vec<f64>,
}

pub struct Occluder {
	pub bounds: [f64; 4],
	pub edges: Vec<f64>,
}

/// How far a source reaches around its center, before its polygon cuts it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum SourceReach {
	/// every elevation (an unbounded radius)
	Unbounded,
	/// a light's or darkness's sphere of its radius
	Sphere,
	/// a sound's: within its radius in plan and within its radius above and below (PointSoundSource#getVolumeMultiplier)
	Cylinder,
}

/// A grid space of a source drawn by grid spaces (perception/grid-spaces.js): its plan polygon, convex and counter-clockwise,
/// standing as far above and below the source's center as the grid's measure reaches there.
pub struct Column {
	/// x, y pairs
	pub points: Vec<[f64; 2]>,
	/// elevation units
	pub half_height: f64,
	/// min_x, min_y, max_x, max_y
	pub bounds: [f64; 4],
}

impl Column {
	/// From a flat path either way round; None for fewer than three points.
	pub fn new(path: &[f64], half_height: f64) -> Option<Column> {
		let mut points: Vec<[f64; 2]> = path.as_chunks::<2>().0.to_vec();
		if points.len() < 3 || !(half_height >= 0.0) {
			return None;
		}
		if crate::geometry::signed_area(path) < 0.0 {
			points.reverse();
		}
		let mut bounds = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
		for &[x, y] in &points {
			bounds = [bounds[0].min(x), bounds[1].min(y), bounds[2].max(x), bounds[3].max(y)];
		}
		Some(Column { points, half_height, bounds })
	}

	/// Whether the column holds the point, relative to the source's center elevation (its outline counts).
	pub fn holds(&self, x: f64, y: f64, elevation_above_center: f64) -> bool {
		if elevation_above_center.abs() > self.half_height || x < self.bounds[0] || x > self.bounds[2] || y < self.bounds[1] || y > self.bounds[3] {
			return false;
		}
		let count = self.points.len();
		(0..count).all(|index| {
			let ([ax, ay], [bx, by]) = (self.points[index], self.points[(index + 1) % count]);
			(bx - ax) * (y - ay) - (by - ay) * (x - ax) >= -1e-9
		})
	}
}

/// A light, darkness or sound source's volume (documents/source-volumes.js): its reach cut to its polygon without walls, and by
/// occluders; one drawn by grid spaces is also cut to its columns.
pub struct SourceVolume {
	/// the types it restricts, as a mask (none for a light without priority or a sound)
	pub types: u8,
	/// its own type (light, darkness or sound), whose barriers cut it
	pub own_type: usize,
	pub priority: f64,
	pub reach: SourceReach,
	/// whether barriers cut it (its source's walls are on)
	pub walls: bool,
	pub center: [f64; 3],
	pub radius_xy: f64,
	pub radius_z: f64,
	/// min_x, min_y, max_x, max_y
	pub bounds: [f64; 4],
	pub edges: Vec<f64>,
	/// an index of the edges' boxes (z -1 to 1, plan rays walking it at 0), for polygons with enough edges to be worth one
	pub edge_index: Option<Bvh>,
	pub occluders: Vec<Occluder>,
	/// a source drawn by grid spaces: its spaces' columns, whose union its reach is cut to (empty for any other)
	pub columns: Vec<Column>,
}

/// Polygons with fewer edges are tested edge by edge.
const EDGES_WORTH_AN_INDEX: usize = 16;
/// Each edge box grows by this (pixels), so a crossing rounding onto its box's border is still found.
const EDGE_BOX_PADDING: f64 = 1e-6;

/// The index of a polygon's edges (EDGE_STRIDE f64s each), or None for a small one.
pub fn edge_index(edges: &[f64]) -> Option<Bvh> {
	use crate::geometry::edges::{EDGE_END_X, EDGE_END_Y, EDGE_STRIDE};
	let count = edges.len() / EDGE_STRIDE;
	if count < EDGES_WORTH_AN_INDEX {
		return None;
	}
	let mut boxes = Vec::with_capacity(count * 6);
	for edge in edges.as_chunks::<EDGE_STRIDE>().0.iter() {
		let (ax, ay, bx, by) = (edge[0], edge[1], edge[EDGE_END_X], edge[EDGE_END_Y]);
		// z from -1 to 1 around the plan rays' 0: a walk along an axis a ray does not move along needs its origin strictly
		// inside the box there (a flat box at the origin would leave only t = 0)
		boxes.extend_from_slice(&[ax.min(bx) - EDGE_BOX_PADDING, ay.min(by) - EDGE_BOX_PADDING, -1.0, ax.max(bx) + EDGE_BOX_PADDING, ay.max(by) + EDGE_BOX_PADDING, 1.0]);
	}
	Some(Bvh::new(boxes, &vec![1; count], 1.0))
}

impl SourceVolume {
	/// Whether its plan bounds overlap a box (min_x, min_y, max_x, max_y).
	pub fn overlaps_plan_box(&self, [min_x, min_y, max_x, max_y]: [f64; 4]) -> bool {
		!(max_x < self.bounds[0] || min_x > self.bounds[2] || max_y < self.bounds[1] || min_y > self.bounds[3])
	}
}

#[derive(Default)]
pub struct Scene {
	pub pixels_per_unit: f64,
	pub level_count: usize,
	pub roofs: Vec<Roof>,
	pub barriers: Vec<Barrier>,
	pub statics: Vec<Primitive>,
	pub static_bvh: Bvh,
	pub volumes: Vec<RegionVolume>,
	pub volume_bvh: Bvh,
	/// each region's area (its outlines united even-odd), by document, for flat floors
	pub region_areas: Vec<(i32, Vec<Path>)>,
	/// each region's area by its document number, built with region_areas
	area_by_document: HashMap<i32, usize>,
	pub tokens: Vec<Token>,
	pub token_bvh: Bvh,
	pub sources: Vec<SourceVolume>,
	/// bumped on every static upload, so caches built from the static part know when it changed
	pub static_generation: u32,
	/// what each source volume sees, worked out once per volume and static upload rather than per ray
	seen_by_source: RefCell<Vec<Option<SeenBySource>>>,
}

/// What a source volume sees, with the static generation it was worked out for.
type SeenBySource = (u32, Rc<Vec<SeenBarrier>>);

impl Scene {
	/// Each region's area, indexed by document for region_area.
	pub fn set_region_areas(&mut self, region_areas: Vec<(i32, Vec<Path>)>) {
		self.area_by_document = region_areas.iter().enumerate().map(|(index, (document, _))| (*document, index)).collect();
		self.region_areas = region_areas;
	}

	/// New source volumes, forgetting what the old ones saw.
	pub fn set_sources(&mut self, sources: Vec<SourceVolume>) {
		self.sources = sources;
		self.seen_by_source.borrow_mut().clear();
	}

	/// A region's area by its document number; none for a region with no faces that floors are drawn on.
	pub fn region_area(&self, document: i32) -> &[Path] {
		self.area_by_document.get(&document).map_or(&[], |&index| self.region_areas[index].1.as_slice())
	}

	pub fn seen_by_source(&self, volume: usize, compute: impl FnOnce() -> Vec<SeenBarrier>) -> Rc<Vec<SeenBarrier>> {
		if let Some(Some((generation, seen))) = self.seen_by_source.borrow().get(volume)
			&& *generation == self.static_generation
		{
			return seen.clone();
		}
		let seen = Rc::new(compute());
		let mut cache = self.seen_by_source.borrow_mut();
		if cache.len() <= volume {
			cache.resize(volume + 1, None);
		}
		cache[volume] = Some((self.static_generation, seen.clone()));
		seen
	}
}
