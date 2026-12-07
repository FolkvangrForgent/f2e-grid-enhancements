//! The 3D raycast over a stored scene: barriers (walls, region sides and faces with Define Barrier behaviors and core
//! surfaces), regions and tokens. ffi/raycast.rs reads the query and writes the hits; API.md documents the options and results.
//!
//! Exact ties: anything exactly at the ray's elevation is settled by `elevationBias`, the ray lying a hair above it ('above')
//! or below it ('below') all along, so A -> B and B -> A agree. An inclusive region top reaches a hair above that. A point
//! exactly on an outline is moved a hair along the ray, then a smaller hair to its positive side. Crossings exactly at the start
//! of the tested range are left out; those exactly at its end are kept.

mod barrier_hits;
pub mod blocks;
mod crossings;
mod inside;
pub mod shadows;
pub mod sources;

use crate::barrier::distance::*;
use crate::barrier::rules::*;
use crate::geometry::edges::*;
use crate::geometry::{Plane, length_3d};
use crate::scene::bvh::RayBounds;
use crate::scene::roof::*;
use crate::scene::*;

pub const AXIS_X: u32 = 1;
pub const AXIS_Y: u32 = 2;
pub const AXIS_Z: u32 = 4;

/// CONST.EDGE_DIRECTION_MODES: which way a one-way barrier restricts a ray.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum EdgeDirectionMode {
	Normal,
	Reversed,
	Both,
}

impl EdgeDirectionMode {
	pub fn from_core(value: f64) -> EdgeDirectionMode {
		match value as u8 {
			1 => EdgeDirectionMode::Reversed,
			2 => EdgeDirectionMode::Both,
			_ => EdgeDirectionMode::Normal,
		}
	}
}

#[derive(Clone, Copy, PartialEq)]
pub enum HitKind {
	Wall = 0,
	Region = 1,
	Token = 2,
	Attenuation = 3,
}

/// How a barrier was crossed: 'towards' the way a one-way barrier restricts (with edgeDirectionMode NORMAL), 'away' the other way.
#[derive(Clone, Copy, PartialEq)]
pub enum CrossedDirection {
	Both = 0,
	Towards = 1,
	Away = 2,
}

/// The barrier that decided a hit.
#[derive(Clone, Copy)]
pub struct DecidingBarrier {
	pub sense: u8,
	pub direction: CrossedDirection,
}

const CORE_SURFACE_BARRIER: DecidingBarrier = DecidingBarrier { sense: SENSE_NORMAL, direction: CrossedDirection::Both };

#[derive(Clone, Copy, PartialEq)]
pub enum Inside {
	No = 0,
	Origin = 1,
	Destination = 2,
}

#[derive(Clone)]
pub struct Hit {
	pub kind: HitKind,
	pub document: i32,
	pub t: f64,
	pub point: [f64; 3],
	pub normal: [f64; 3],
	pub blocking: bool,
	pub limited: bool,
	pub entering: Option<bool>,
	pub inside: Inside,
	pub attenuated: bool,
	pub forgiven: bool,
	pub surface: i32,
	pub barrier: Option<DecidingBarrier>,
	/// the endpoint a limited wall is crossed exactly at
	wall_vertex: Option<[f64; 2]>,
	/// orders hits at exactly the same t: -2 an inside hit at the range start, -1 / 1 a horizontal face the hair moves earlier /
	/// later, (-0.5, 0.5) a corner crossing, 0 any other crossing, 2 an inside hit at the range end
	sub_t: f64,
	/// then by primitive, so the result does not depend on the tree walk
	tie_break: f64,
}

impl Hit {
	fn new(kind: HitKind, document: i32, t: f64, point: [f64; 3], normal: [f64; 3]) -> Hit {
		Hit {
			kind,
			document,
			t,
			point,
			normal,
			blocking: false,
			limited: false,
			entering: None,
			inside: Inside::No,
			attenuated: false,
			forgiven: false,
			surface: -1,
			barrier: None,
			wall_vertex: None,
			sub_t: 0.0,
			tie_break: 0.0,
		}
	}
}

/// The options of a raycast, as the query buffer gives them.
pub struct QueryOptions {
	pub type_index: usize,
	pub edge_direction_mode: EdgeDirectionMode,
	pub is_above: bool,
	pub use_threshold: bool,
	pub external_radius: f64,
	/// NaN for none (the ray's length)
	pub radius: f64,
	pub t_min: f64,
	pub t_max: f64,
	pub stop: bool,
	/// also keep barriers the ray passes without effect (one-way the other way, or let through by a threshold)
	pub all_barriers: bool,
	/// a hit for each region and token holding an end of the tested range
	pub containing: bool,
	pub walls: bool,
	pub regions: bool,
	pub tokens: bool,
	pub attenuation_multiplier: f64,
	/// None: every level
	pub active_levels: Option<Vec<i32>>,
}

/// Where a barrier lets a ray through, blocks or limits it: normal and limited are the behaviors that block or limit,
/// attenuation_t where a ray an attenuating barrier let through runs out (NaN if none).
struct BarrierResult {
	normal: i32,
	limited: i32,
	attenuation_t: f64,
	deciding: Option<DecidingBarrier>,
}

pub struct Query<'a> {
	pub scene: &'a Scene,
	pub bounds: RayBounds,
	pub origin: [f64; 3],
	pub delta: [f64; 3],
	pub destination: [f64; 2],
	pub axes: u32,
	pub t_min: f64,
	/// the end of the requested range (t_max may move in)
	pub range_end: f64,
	pub type_index: usize,
	pub type_bit: u8,
	edge_direction_mode: EdgeDirectionMode,
	pub is_above: bool,
	/// lying a hair above (or below) itself, the ray meets a horizontal plane a hair later or earlier
	crossing_moves_later: bool,
	use_threshold: bool,
	pub external_radius: f64,
	pub radius: f64,
	/// in pixels, for thresholds and attenuation, which are measured in 3D
	pub ray_length: f64,
	pub pixels_per_unit: f64,
	pub attenuation_multiplier: f64,
	active_levels: ActiveLevels,
	stop: bool,
	all_barriers: bool,
	first_limited_t: f64,
	second_limited_t: f64,
	pub hits: Vec<Hit>,
	tie_break: f64,
	sub_t: f64,
	contained_t: f64,
	contained_point: [f64; 3],
	contained_is_ray_end: bool,
}

impl<'a> Query<'a> {
	/// None when the ray tests nothing: no length, or an empty range.
	pub fn begin(scene: &'a Scene, origin: [f64; 3], destination: [f64; 3], options: &QueryOptions) -> Option<Query<'a>> {
		let delta = [destination[0] - origin[0], destination[1] - origin[1], destination[2] - origin[2]];
		let axes = (if delta[0] != 0.0 { AXIS_X } else { 0 }) | (if delta[1] != 0.0 { AXIS_Y } else { 0 }) | (if delta[2] != 0.0 { AXIS_Z } else { 0 });
		let t_min = options.t_min.max(0.0);
		let t_max = options.t_max.min(1.0);
		if axes == 0 || t_min > t_max {
			return None;
		}
		let pixels_per_unit = scene.pixels_per_unit;
		let ray_length = length_3d(delta[0], delta[1], delta[2] * pixels_per_unit);
		let radius = if options.radius >= 0.0 { options.radius } else { ray_length };
		let active_levels = ActiveLevels::new(options.active_levels.as_deref(), scene.level_count);
		Some(Query {
			scene,
			bounds: RayBounds::new(origin, delta, t_min, t_max),
			origin,
			delta,
			destination: [destination[0], destination[1]],
			axes,
			t_min,
			range_end: t_max,
			type_index: options.type_index,
			type_bit: 1 << options.type_index,
			edge_direction_mode: options.edge_direction_mode,
			is_above: options.is_above,
			crossing_moves_later: options.is_above == (delta[2] < 0.0),
			use_threshold: options.use_threshold,
			external_radius: options.external_radius,
			radius,
			ray_length,
			pixels_per_unit,
			attenuation_multiplier: options.attenuation_multiplier,
			active_levels,
			stop: options.stop,
			all_barriers: options.all_barriers,
			first_limited_t: f64::INFINITY,
			second_limited_t: f64::INFINITY,
			hits: Vec::new(),
			tie_break: -1.0,
			sub_t: 0.0,
			contained_t: 0.0,
			contained_point: [0.0; 3],
			contained_is_ray_end: false,
		})
	}

	pub fn run(mut self, options: &QueryOptions) -> Vec<Hit> {
		let scene = self.scene;
		if options.containing {
			self.add_volumes_containing(self.t_min, false, options.regions, options.tokens);
			self.add_volumes_containing(self.bounds.t_max, true, options.regions, options.tokens);
		}
		let mut static_mask = 0;
		if self.axes & (AXIS_X | AXIS_Y) != 0 {
			static_mask |= (if options.walls { self.type_bit } else { 0 }) | (if options.regions { REGION_SIDE_MASK } else { 0 });
		}
		if self.axes & AXIS_Z != 0 && options.regions {
			static_mask |= REGION_FACE_MASK;
		}
		// a sloped face can be crossed without climbing
		if options.regions {
			static_mask |= REGION_SLOPE_MASK;
		}
		if static_mask != 0 {
			scene.static_bvh.visit_along_ray(&mut self, |query| &mut query.bounds, static_mask, &mut |query, index| query.visit_static(index));
		}
		if options.tokens {
			scene.token_bvh.visit_along_ray(&mut self, |query| &mut query.bounds, UNIFORM_MASK, &mut |query, index| query.cross_token(index));
		}
		let mut hits = std::mem::take(&mut self.hits);
		hits.sort_by(|first, second| first.t.total_cmp(&second.t).then(first.sub_t.total_cmp(&second.sub_t)).then(first.tie_break.total_cmp(&second.tie_break)));
		if self.stop {
			let t_max = self.bounds.t_max;
			while hits.last().is_some_and(|hit| hit.t > t_max) {
				hits.pop();
			}
		}
		// The first limited crossing is let through and the next blocks. Limited walls joined at the point the ray passes (a window
		// drawn as two segments) are one crossing.
		let Some(first) = hits.iter().position(|hit| hit.blocking && hit.limited) else { return hits };
		let shared_vertex = hits[first].wall_vertex;
		for (index, hit) in hits.iter_mut().enumerate() {
			let joins_first = hit.blocking && hit.limited && hit.wall_vertex.is_some() && shared_vertex.is_some() && hit.wall_vertex == shared_vertex;
			if index != first && !joins_first {
				continue;
			}
			hit.blocking = false;
			hit.forgiven = true;
		}
		hits
	}

	fn add_hit(&mut self, mut hit: Hit) {
		hit.tie_break = self.tie_break;
		hit.sub_t = self.sub_t;
		self.sub_t = 0.0;
		let (t, blocking, limited) = (hit.t, hit.blocking, hit.limited);
		self.hits.push(hit);
		if self.stop && blocking {
			self.lower_t_max(t, limited);
		}
	}

	/// Pull t_max in to the nearest possible final blocker, so the tree walk skips everything behind it. For limited crossings
	/// that is the second distinct t (joined limited walls share a t).
	fn lower_t_max(&mut self, t: f64, limited: bool) {
		if !limited {
			if t < self.bounds.t_max {
				self.bounds.t_max = t;
			}
			return;
		}
		if t == self.first_limited_t || t == self.second_limited_t {
			return;
		}
		if t < self.first_limited_t {
			self.second_limited_t = self.first_limited_t;
			self.first_limited_t = t;
		} else if t < self.second_limited_t {
			self.second_limited_t = t;
		}
		if self.second_limited_t < self.bounds.t_max {
			self.bounds.t_max = self.second_limited_t;
		}
	}

	pub fn point_at(&self, t: f64) -> [f64; 3] {
		[self.origin[0] + self.delta[0] * t, self.origin[1] + self.delta[1] * t, self.origin[2] + self.delta[2] * t]
	}

	/// A horizontal face's crossing passes its exact elevation.
	fn point_at_elevation(&self, t: f64, elevation: f64) -> [f64; 3] {
		[self.origin[0] + self.delta[0] * t, self.origin[1] + self.delta[1] * t, elevation]
	}

	fn horizontal_face_normal(&self) -> [f64; 3] {
		[0.0, 0.0, if self.delta[2] < 0.0 { 1.0 } else { -1.0 }]
	}

	/// Seen from above, within (t_min, t_max], else None.
	fn edge_crossing(&self, start_x: f64, start_y: f64, end_x: f64, end_y: f64) -> Option<Crossing> {
		let found = crossing(self.origin[0], self.origin[1], self.destination[0], self.destination[1], start_x, start_y, end_x, end_y)?;
		(found.t > self.t_min && found.t <= self.bounds.t_max).then_some(found)
	}

	/// Within (t_min, t_max], else NaN. Exactly at an end of the requested range the elevation hair moves the crossing in or out.
	fn plane_crossing_t(&self, elevation: f64, moves_later: bool) -> f64 {
		let t = (elevation - self.origin[2]) / self.delta[2];
		self.within_range(t, moves_later)
	}

	/// climb: how much the ray rises above the plane per unit of t.
	fn slope_crossing_t(&self, plane: Plane, climb: f64, moves_later: bool) -> f64 {
		if climb == 0.0 {
			return f64::NAN;
		}
		let t = (plane.a + plane.b * self.origin[0] + plane.c * self.origin[1] - self.origin[2]) / climb;
		self.within_range(t, moves_later)
	}

	fn within_range(&self, t: f64, moves_later: bool) -> f64 {
		if t == self.t_min {
			return if moves_later { t } else { f64::NAN };
		}
		if t == self.range_end {
			return if moves_later { f64::NAN } else { t };
		}
		if t > self.t_min && t <= self.bounds.t_max { t } else { f64::NAN }
	}

	/// Pixel space, facing the ray's origin.
	fn slope_normal(&self, plane: Plane, climb: f64) -> [f64; 3] {
		let x = -plane.b * self.pixels_per_unit;
		let y = -plane.c * self.pixels_per_unit;
		let scale = (if climb < 0.0 { 1.0 } else { -1.0 }) / length_3d(x, y, 1.0);
		[x * scale, y * scale, scale]
	}

	/// [bottom, top) above, (bottom, top] below; an inclusive top makes 'above' [bottom, top].
	fn is_elevation_within(&self, elevation: f64, bottom: f64, top: f64, top_inclusive: bool) -> bool {
		if !self.is_above {
			return bottom < elevation && elevation <= top;
		}
		bottom <= elevation && if top_inclusive { elevation <= top } else { elevation < top }
	}

	fn visit_static(&mut self, index: usize) {
		let scene = self.scene;
		self.tie_break = index as f64;
		match &scene.statics[index] {
			Primitive::Wall(wall) => self.cross_wall(wall),
			Primitive::Side(side) => {
				if self.active_levels.includes_any(&side.level_indexes) {
					let roof = side.roof.map(|roof| &scene.roofs[roof]);
					self.cross_prism_sides(&side.edges, side.bottom, side.top, side.top_inclusive, roof, HitKind::Region, side.document, &side.barriers);
				}
			}
			Primitive::Face(face) => self.cross_region_face(face),
		}
	}

	/// Where an attenuated ray runs out: it blocks. The reach is a distance from the ray's origin, so the ray runs out on a sphere
	/// around the origin, whose normal facing the origin points back along the ray.
	fn add_attenuation_hit(&mut self, document: i32, t: f64, barrier: Option<DecidingBarrier>) {
		let mut hit = Hit::new(HitKind::Attenuation, document, t, self.point_at(t), self.back_along_ray_normal());
		hit.blocking = true;
		hit.barrier = barrier;
		self.add_hit(hit);
	}

	pub fn back_along_ray_normal(&self) -> [f64; 3] {
		let delta_z = self.delta[2] * self.pixels_per_unit;
		let length = length_3d(self.delta[0], self.delta[1], delta_z);
		[-self.delta[0] / length, -self.delta[1] / length, -delta_z / length]
	}

	/// Scaled to a unit sphere it is a t² + 2 b t + c = 0, with roots (-b ∓ √(b² - a c)) / a. None on a miss.
	pub fn ellipsoid_crossing_ts(&self, center: [f64; 3], radius: [f64; 3]) -> Option<[f64; 2]> {
		let unit_start = [(self.origin[0] - center[0]) / radius[0], (self.origin[1] - center[1]) / radius[1], (self.origin[2] - center[2]) / radius[2]];
		let unit_delta = [self.delta[0] / radius[0], self.delta[1] / radius[1], self.delta[2] / radius[2]];
		let a = unit_delta[0] * unit_delta[0] + unit_delta[1] * unit_delta[1] + unit_delta[2] * unit_delta[2];
		let b = unit_start[0] * unit_delta[0] + unit_start[1] * unit_delta[1] + unit_start[2] * unit_delta[2];
		let c = unit_start[0] * unit_start[0] + unit_start[1] * unit_start[1] + unit_start[2] * unit_start[2] - 1.0;
		let discriminant = b * b - a * c;
		if !(discriminant >= 0.0) {
			return None;
		}
		let root = discriminant.sqrt();
		Some([(-b - root) / a, (-b + root) / a])
	}

	/// toward_origin is 1 at an entry, -1 at an exit.
	pub fn ellipsoid_normal(&self, point: [f64; 3], center: [f64; 3], radius: [f64; 3], toward_origin: f64) -> [f64; 3] {
		let gradient_x = (point[0] - center[0]) / (radius[0] * radius[0]);
		let gradient_y = (point[1] - center[1]) / (radius[1] * radius[1]);
		let gradient_z = (point[2] - center[2]) / (radius[2] * radius[2] * self.pixels_per_unit);
		let length = length_3d(gradient_x, gradient_y, gradient_z);
		let scale = toward_origin / if length != 0.0 { length } else { 1.0 };
		[gradient_x * scale, gradient_y * scale, gradient_z * scale]
	}
}
