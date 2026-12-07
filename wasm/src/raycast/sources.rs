//! The raycast through light, darkness and sound source volumes (scripts/documents/source-volumes.js builds them), each cut
//! by what barriers hide from its source.

use crate::barrier::rules::*;
use crate::barrier::seen::{SeenBarrier, SeenFrom, SeenShape, barriers_seen_from};
use crate::geometry::edges::*;
use crate::raycast::shadows::{Normal, Stretch, Triangle, segment_meets_triangle, shadow_frame, union_of};
use crate::raycast::{AXIS_X, AXIS_Y, EdgeDirectionMode, Query, QueryOptions};
use crate::scene::bvh::RayBounds;
use crate::scene::*;

/// Another source's edges cut a source fully, at any distance.
const OCCLUDER_RESTRICTION: Restriction = OUTRIGHT;

/// is_point_inside_edges_toward for the volume's polygon (nudged along the ray), through its edge index when it has one.
fn is_inside_polygon(volume: &SourceVolume, x: f64, y: f64, dx: f64, dy: f64) -> bool {
	let Some(index) = &volume.edge_index else { return is_point_inside_edges_toward(&volume.edges, x, y, dx, dy, 1.0) };
	let test = InsideTest::new(x, y, dx, dy, 1.0);
	let mut inside = false;
	index.visit_overlapping(&test.candidate_box(), 1, &mut |primitive| inside ^= test.edge_flips(&volume.edges[primitive * EDGE_STRIDE..(primitive + 1) * EDGE_STRIDE]));
	inside
}

/// A shadow's start and end within [from_t, to_t], as events (t, limited, change, normal).
fn push_shadow_events(events: &mut Vec<(f64, bool, i32, Normal)>, shadow: Stretch, limited: bool, from_t: f64, to_t: f64) {
	let low = shadow.from.max(from_t);
	let high = shadow.to.min(to_t);
	if low < high {
		events.push((low, limited, 1, shadow.from_normal));
		events.push((high, limited, -1, shadow.to_normal));
	}
}

/// What ends a span: a surface (the source's reach, a polygon side or a shadow side) with its normal, or an end of the tested
/// range inside the volume.
#[derive(Clone, Copy)]
enum Boundary {
	Surface(Normal),
	RangeEnd,
}

/// Where the ray is within a source's reach: entry and exit t, each with its normal toward the side the ray comes from (none
/// where the reach does not end). None on a miss or a touch.
fn reach_crossing(query: &Query, volume: &SourceVolume) -> Option<(f64, Normal, f64, Normal)> {
	match volume.reach {
		SourceReach::Unbounded => Some((f64::NEG_INFINITY, None, f64::INFINITY, None)),
		SourceReach::Sphere => {
			let radius = [volume.radius_xy, volume.radius_xy, volume.radius_z];
			let [entry, exit] = query.ellipsoid_crossing_ts(volume.center, radius)?;
			let normal = |t: f64, toward_origin: f64| Some(query.ellipsoid_normal(query.point_at(t), volume.center, radius, toward_origin));
			(entry < exit).then(|| (entry, normal(entry, 1.0), exit, normal(exit, -1.0)))
		}
		SourceReach::Cylinder => cylinder_crossing(query, volume),
	}
}

/// Within its radius in plan and its height (radius_z) above and below its center, both ends included: the circle's crossing in
/// plan and the slab's in elevation, whichever is later going in and earlier coming out.
fn cylinder_crossing(query: &Query, volume: &SourceVolume) -> Option<(f64, Normal, f64, Normal)> {
	let [center_x, center_y, center_z] = volume.center;
	let (start_x, start_y) = (query.origin[0] - center_x, query.origin[1] - center_y);
	let [delta_x, delta_y, delta_z] = query.delta;
	let a = delta_x * delta_x + delta_y * delta_y;
	let c = start_x * start_x + start_y * start_y - volume.radius_xy * volume.radius_xy;
	let (side_entry, side_exit) = if a == 0.0 {
		if c > 0.0 {
			return None;
		}
		(f64::NEG_INFINITY, f64::INFINITY)
	} else {
		let b = start_x * delta_x + start_y * delta_y;
		let discriminant = b * b - a * c;
		if !(discriminant >= 0.0) {
			return None;
		}
		let root = discriminant.sqrt();
		((-b - root) / a, (-b + root) / a)
	};
	let start_z = query.origin[2] - center_z;
	let (cap_entry, cap_exit) = if delta_z == 0.0 {
		if start_z.abs() > volume.radius_z {
			return None;
		}
		(f64::NEG_INFINITY, f64::INFINITY)
	} else {
		let (bottom_t, top_t) = ((-volume.radius_z - start_z) / delta_z, (volume.radius_z - start_z) / delta_z);
		(bottom_t.min(top_t), bottom_t.max(top_t))
	};
	let side_normal = |t: f64, toward_origin: f64| {
		let point = query.point_at(t);
		let (x, y) = (point[0] - center_x, point[1] - center_y);
		let length = x.hypot(y);
		let scale = toward_origin / if length != 0.0 { length } else { 1.0 };
		Some([x * scale, y * scale, 0.0])
	};
	// going in through the top or out through the bottom faces up
	let cap_normal = |toward_origin: f64| Some([0.0, 0.0, if delta_z < 0.0 { toward_origin } else { -toward_origin }]);
	let (entry, entry_normal) = if cap_entry > side_entry { (cap_entry, cap_normal(1.0)) } else { (side_entry, side_normal(side_entry, 1.0)) };
	let (exit, exit_normal) = if cap_exit < side_exit { (cap_exit, cap_normal(-1.0)) } else { (side_exit, side_normal(side_exit, -1.0)) };
	(entry < exit).then_some((entry, entry_normal, exit, exit_normal))
}

/// Where the ray is inside one column: entry and exit t, each with its normal toward the side the ray comes from. The plan
/// polygon is clipped as a convex one, side by side, and the elevation as a slab. None on a miss or a touch.
fn column_crossing(query: &Query, column: &Column, center_z: f64) -> Option<(f64, Normal, f64, Normal)> {
	let [origin_x, origin_y, origin_z] = query.origin;
	let [delta_x, delta_y, delta_z] = query.delta;
	let (mut entry, mut entry_normal, mut exit, mut exit_normal) = (f64::NEG_INFINITY, None, f64::INFINITY, None);
	let count = column.points.len();
	for index in 0..count {
		let ([ax, ay], [bx, by]) = (column.points[index], column.points[(index + 1) % count]);
		// outward, as the points run counter-clockwise
		let (normal_x, normal_y) = (by - ay, ax - bx);
		let length = normal_x.hypot(normal_y);
		if length == 0.0 {
			continue;
		}
		let (normal_x, normal_y) = (normal_x / length, normal_y / length);
		let outside = normal_x * (origin_x - ax) + normal_y * (origin_y - ay);
		let toward = normal_x * delta_x + normal_y * delta_y;
		if toward == 0.0 {
			if outside > 0.0 {
				return None;
			}
			continue;
		}
		let t = -outside / toward;
		if toward < 0.0 {
			if t > entry {
				(entry, entry_normal) = (t, Some([normal_x, normal_y, 0.0]));
			}
		} else if t < exit {
			(exit, exit_normal) = (t, Some([-normal_x, -normal_y, 0.0]));
		}
	}
	let (bottom, top) = (center_z - column.half_height, center_z + column.half_height);
	if delta_z == 0.0 {
		if origin_z < bottom || origin_z > top {
			return None;
		}
	} else {
		let (bottom_t, top_t) = ((bottom - origin_z) / delta_z, (top - origin_z) / delta_z);
		// going down, in through the top (facing up, toward the origin) and out through the bottom (facing up, back inside)
		let up = if delta_z < 0.0 { 1.0 } else { -1.0 };
		let (cap_entry, cap_exit) = (bottom_t.min(top_t), bottom_t.max(top_t));
		if cap_entry > entry {
			(entry, entry_normal) = (cap_entry, Some([0.0, 0.0, up]));
		}
		if cap_exit < exit {
			(exit, exit_normal) = (cap_exit, Some([0.0, 0.0, up]));
		}
	}
	(entry < exit).then_some((entry, entry_normal, exit, exit_normal))
}

/// Neighbouring columns share sides: a ray leaving one where it enters the next stays inside.
const COLUMN_JOIN: f64 = 1e-9;

/// Where the ray is inside the union of the columns within [from_t, to_t], in order: (from, normal, to, normal) each.
fn column_union(query: &Query, volume: &SourceVolume, from_t: f64, to_t: f64) -> Vec<(f64, Normal, f64, Normal)> {
	let mut crossings: Vec<(f64, Normal, f64, Normal)> =
		volume.columns.iter().filter_map(|column| column_crossing(query, column, volume.center[2])).filter(|&(entry, _, exit, _)| exit > from_t && entry < to_t).collect();
	crossings.sort_by(|first, second| first.0.total_cmp(&second.0));
	let mut union: Vec<(f64, Normal, f64, Normal)> = Vec::new();
	for crossing in crossings {
		match union.last_mut() {
			Some(last) if crossing.0 <= last.2 + COLUMN_JOIN => {
				if crossing.2 > last.2 {
					(last.2, last.3) = (crossing.2, crossing.3);
				}
			}
			_ => union.push(crossing),
		}
	}
	union
}

/// The stretches cut to the columns' union; a column's side, top or bottom is a boundary where it cuts one.
fn cut_to_columns(stretches: Vec<InsideStretch>, union: &[(f64, Normal, f64, Normal)]) -> Vec<InsideStretch> {
	let mut cut = Vec::new();
	for stretch in &stretches {
		for &(entry, entry_normal, exit, exit_normal) in union {
			let (from, from_boundary) = if entry > stretch.from { (entry, Boundary::Surface(entry_normal)) } else { (stretch.from, stretch.from_boundary) };
			let (to, to_boundary) = if exit < stretch.to { (exit, Boundary::Surface(exit_normal)) } else { (stretch.to, stretch.to_boundary) };
			if from < to {
				cut.push(InsideStretch { from, to, from_boundary, to_boundary });
			}
		}
	}
	cut
}

struct InsideStretch {
	from: f64,
	to: f64,
	from_boundary: Boundary,
	to_boundary: Boundary,
}

pub struct SourceSpan {
	pub volume: usize,
	pub enter_t: f64,
	pub enter_point: [f64; 3],
	pub enter_normal: Normal,
	pub exit_t: f64,
	pub exit_point: [f64; 3],
	pub exit_normal: Normal,
	pub starts_inside: bool,
	pub ends_inside: bool,
}

struct SourceQuery<'a, 'q> {
	query: &'q Query<'a>,
	spans: Vec<SourceSpan>,
}

impl SourceQuery<'_, '_> {
	/// The stretches of the ray inside the volume: its reach cut to its polygon and to what barriers and occluders hide from the
	/// source. The caller has checked the ray's plan bounds against the volume's.
	fn cross_source_volume(&mut self, volume_index: usize, volume: &SourceVolume, seen: &[SeenBarrier]) {
		let query = self.query;
		// a tangent line touches the reach without going in
		let Some((reach_entry_t, reach_entry_normal, reach_exit_t, reach_exit_normal)) = reach_crossing(query, volume) else { return };
		let from_t = reach_entry_t.max(query.t_min);
		let to_t = reach_exit_t.min(query.bounds.t_max);
		if !(from_t < to_t) {
			return;
		}

		// the stretches inside the sphere and the polygon
		let edges = &volume.edges;
		let from_point = query.point_at(from_t);
		let mut inside_from = is_inside_polygon(volume, from_point[0], from_point[1], query.delta[0], query.delta[1]).then_some(from_t);
		let mut from_boundary = if from_t == reach_entry_t && reach_entry_t > query.t_min { Boundary::Surface(reach_entry_normal) } else { Boundary::RangeEnd };
		let mut stretches: Vec<InsideStretch> = Vec::new();
		if query.axes & (AXIS_X | AXIS_Y) != 0 {
			let mut crossings: Vec<(f64, [f64; 3], bool)> = Vec::new();
			let mut cross_edge = |edge: &[f64]| {
				let Some(found) = crossing(query.origin[0], query.origin[1], query.destination[0], query.destination[1], edge[0], edge[1], edge[EDGE_END_X], edge[EDGE_END_Y]) else { return };
				if !(found.t > from_t) || found.t > to_t || !found.is_counted() {
					return;
				}
				let (normal_x, normal_y) = (edge[EDGE_NORMAL_X], edge[EDGE_NORMAL_Y]);
				let is_entering = normal_x * query.delta[0] + normal_y * query.delta[1] < 0.0;
				let toward_origin = if is_entering { 1.0 } else { -1.0 };
				crossings.push((found.t, [normal_x * toward_origin, normal_y * toward_origin, 0.0], is_entering));
			};
			match &volume.edge_index {
				// only edges whose box the stretch passes through can cross it there
				Some(index) => {
					let mut bounds = RayBounds::new([query.origin[0], query.origin[1], 0.0], [query.delta[0], query.delta[1], 0.0], from_t, to_t);
					index.visit_along_ray(&mut bounds, |bounds| bounds, 1, &mut |_, primitive| cross_edge(&edges[primitive * EDGE_STRIDE..(primitive + 1) * EDGE_STRIDE]));
				}
				None => edges.as_chunks::<EDGE_STRIDE>().0.iter().for_each(|edge| cross_edge(edge)),
			}
			crossings.sort_by(|first, second| first.0.total_cmp(&second.0));
			for (t, normal, is_entering) in crossings {
				if is_entering {
					inside_from = Some(t);
					from_boundary = Boundary::Surface(Some(normal));
				} else if let Some(from) = inside_from {
					stretches.push(InsideStretch { from, to: t, from_boundary, to_boundary: Boundary::Surface(Some(normal)) });
					inside_from = None;
				}
			}
		}
		if let Some(from) = inside_from {
			stretches.push(InsideStretch { from, to: to_t, from_boundary, to_boundary: if to_t == reach_exit_t { Boundary::Surface(reach_exit_normal) } else { Boundary::RangeEnd } });
		}
		// by grid spaces: only within its columns, each as high as the grid's measure reaches there
		if !volume.columns.is_empty() && !stretches.is_empty() {
			stretches = cut_to_columns(stretches, &column_union(query, volume, from_t, to_t));
		}
		if stretches.is_empty() {
			return;
		}

		// less what is hidden from the source; a shadow's sides are boundaries too, each with its normal (a degenerate one falls back
		// to the normal back along the ray)
		let shadows = self.source_shadows(volume, seen, stretches[0].from, stretches[stretches.len() - 1].to);
		let back = query.back_along_ray_normal();
		for stretch in &stretches {
			let (mut from, mut start_boundary) = (stretch.from, stretch.from_boundary);
			for shadow in &shadows {
				if shadow.to <= from || shadow.from >= stretch.to {
					continue;
				}
				if shadow.from > from {
					self.add_source_span(volume_index, from, shadow.from, start_boundary, Boundary::Surface(Some(shadow.from_normal.unwrap_or(back))));
				}
				from = shadow.to;
				start_boundary = Boundary::Surface(Some(shadow.to_normal.unwrap_or(back)));
			}
			if from < stretch.to {
				self.add_source_span(volume_index, from, stretch.to, start_boundary, stretch.to_boundary);
			}
		}
	}

	fn add_source_span(&mut self, volume_index: usize, from: f64, to: f64, from_boundary: Boundary, to_boundary: Boundary) {
		let (enter_point, enter_normal) = self.span_end(from, from_boundary);
		let (exit_point, exit_normal) = self.span_end(to, to_boundary);
		self.spans.push(SourceSpan {
			volume: volume_index,
			enter_t: from,
			enter_point,
			enter_normal,
			exit_t: to,
			exit_point,
			exit_normal,
			starts_inside: matches!(from_boundary, Boundary::RangeEnd),
			ends_inside: matches!(to_boundary, Boundary::RangeEnd),
		});
	}

	fn span_end(&self, t: f64, boundary: Boundary) -> ([f64; 3], Normal) {
		let normal = match boundary {
			Boundary::Surface(normal) => normal,
			Boundary::RangeEnd => None,
		};
		(self.query.point_at(t), normal)
	}

	/// Core's cut of a source's area by walls, in 3D: barriers restricting its own type, with the raycast's rules, and occluders
	/// at every elevation.
	fn source_shadows(&self, volume: &SourceVolume, seen: &[SeenBarrier], from_t: f64, to_t: f64) -> Vec<Stretch> {
		let query = self.query;
		let scene = query.scene;
		let source = volume.center;
		let Some(frame) = shadow_frame(source, query.origin, query.delta, query.pixels_per_unit) else { return Vec::new() };
		let from = query.point_at(from_t);
		let to = query.point_at(to_t);
		let min_z = source[2].min(from[2]).min(to[2]);
		let max_z = source[2].max(from[2]).max(to[2]);
		// Heights lowered a hair; only unbounded ones are cut, to just past the shadows' triangle and the side's other end, since
		// cutting finite sloped ends would change the side.
		let side_heights = |bottom: f64, top: f64, bottom_b: f64, top_b: f64| {
			let below = min_z.min(top).min(top_b) - 1.0;
			let above = max_z.max(bottom).max(bottom_b) + 1.0;
			let bounded = |elevation: f64| {
				(if elevation.is_finite() {
					elevation
				} else if elevation > 0.0 {
					above
				} else {
					below
				}) - ELEVATION_HAIR
			};
			(bounded(bottom), bounded(top), bounded(bottom_b), bounded(top_b))
		};
		// (t, limited, change, normal): a normal shadow or two limited ones hide
		let mut events: Vec<(f64, bool, i32, Normal)> = Vec::new();
		let add_shadows = |events: &mut Vec<(f64, bool, i32, Normal)>, stretches: Vec<Stretch>, restriction: Restriction| {
			let mut hidden = union_of(stretches);
			if restriction.reach != f64::INFINITY {
				hidden = self.beyond_reach(hidden, source, restriction.reach);
			}
			let limited = restriction.kind == RestrictionKind::Limited;
			for shadow in hidden {
				push_shadow_events(events, shadow, limited, from_t, to_t);
			}
		};
		// what can hide part of the stretch lies within the triangle (source, stretch) seen from above
		let triangle = Triangle { x0: source[0], y0: source[1], x1: from[0], y1: from[1], x2: to[0], y2: to[1] };
		let is_triangle_too_thin = triangle.is_too_thin();
		let query_box = [source[0].min(from[0]).min(to[0]), source[1].min(from[1]).min(to[1]), min_z, source[0].max(from[0]).max(to[0]), source[1].max(from[1]).max(to[1]), max_z];
		for barrier in seen {
			if !scene.static_bvh.primitive_overlaps(barrier.primitive, &query_box) {
				continue;
			}
			match barrier.shape {
				SeenShape::Face { elevation, plane } => {
					let Primitive::Face(face) = &scene.statics[barrier.primitive] else { continue };
					add_shadows(&mut events, frame.face_shadows(&face.edges, EDGE_STRIDE, EDGE_END_X, EDGE_END_Y, elevation, plane), barrier.restriction);
				}
				SeenShape::Vertical { ax, ay, bx, by, bottom, top, bottom_b, top_b, is_door } => {
					if is_door && matches!(&scene.statics[barrier.primitive], Primitive::Wall(wall) if wall.is_open) {
						continue;
					}
					if !segment_meets_triangle(ax, ay, bx, by, &triangle) {
						continue;
					}
					let (bottom, top, bottom_b, top_b) = side_heights(bottom, top, bottom_b, top_b);
					let Some(shadow) = frame.quad_shadow(ax, ay, bx, by, bottom, top, bottom_b, top_b) else { continue };
					// one stretch is its own union: no list unless an attenuated barrier's reach cuts it
					if barrier.restriction.reach == f64::INFINITY {
						push_shadow_events(&mut events, shadow, barrier.restriction.kind == RestrictionKind::Limited, from_t, to_t);
					} else {
						add_shadows(&mut events, vec![shadow], barrier.restriction);
					}
				}
			}
		}
		// Another source's edges block one way, from outside it (core's source edges, EDGE_DIRECTIONS.LEFT), at every elevation: an
		// edge hides what is behind it when the source is on its outer side.
		for occluder in &volume.occluders {
			let [occluder_min_x, occluder_min_y, occluder_max_x, occluder_max_y] = occluder.bounds;
			if query_box[3] < occluder_min_x || query_box[4] < occluder_min_y || query_box[0] > occluder_max_x || query_box[1] > occluder_max_y {
				continue;
			}
			let mut stretches = Vec::new();
			for edge in occluder.edges.as_chunks::<EDGE_STRIDE>().0.iter() {
				let (ax, ay, bx, by) = (edge[0], edge[1], edge[EDGE_END_X], edge[EDGE_END_Y]);
				// an edge wholly to one side of the triangle's box cannot meet it (unless it is too thin to test: then every edge does)
				if !is_triangle_too_thin && (ax.max(bx) < query_box[0] || ay.max(by) < query_box[1] || ax.min(bx) > query_box[3] || ay.min(by) > query_box[4]) {
					continue;
				}
				if edge[EDGE_NORMAL_X] * (source[0] - ax) + edge[EDGE_NORMAL_Y] * (source[1] - ay) <= 0.0 {
					continue;
				}
				if !segment_meets_triangle(ax, ay, bx, by, &triangle) {
					continue;
				}
				let (bottom, top, bottom_b, top_b) = side_heights(f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY);
				stretches.extend(frame.quad_shadow(ax, ay, bx, by, bottom, top, bottom_b, top_b));
			}
			if !stretches.is_empty() {
				add_shadows(&mut events, stretches, OCCLUDER_RESTRICTION);
			}
		}
		if events.is_empty() {
			return Vec::new();
		}
		// in order along the ray, ends before starts at the same t; hidden while a normal shadow or two limited ones cover it
		events.sort_by(|first, second| first.0.total_cmp(&second.0).then(first.2.cmp(&second.2)));
		let mut hidden = Vec::new();
		let (mut normal_count, mut limited_count) = (0i32, 0i32);
		let mut hidden_from: Option<(f64, Normal)> = None;
		for (t, limited, change, normal) in events {
			if limited {
				limited_count += change;
			} else {
				normal_count += change;
			}
			let is_hidden = normal_count > 0 || limited_count > 1;
			match hidden_from {
				None if is_hidden => hidden_from = Some((t, normal)),
				Some((start, start_normal)) if !is_hidden => {
					if t > start {
						hidden.push(Stretch { from: start, to: t, from_normal: start_normal, to_normal: normal });
					}
					hidden_from = None;
				}
				_ => {}
			}
		}
		union_of(hidden)
	}

	/// An attenuated barrier only hides beyond its reach from the source. New ends are on the sphere of that radius.
	fn beyond_reach(&self, stretches: Vec<Stretch>, source: [f64; 3], reach: f64) -> Vec<Stretch> {
		let query = self.query;
		let radius = [reach, reach, reach / query.pixels_per_unit];
		let Some([near_t, far_t]) = query.ellipsoid_crossing_ts(source, radius) else { return stretches };
		let sphere_normal = |t: f64, toward_origin: f64| Some(query.ellipsoid_normal(query.point_at(t), source, radius, toward_origin));
		let mut beyond = Vec::new();
		for stretch in stretches {
			if stretch.from < near_t {
				beyond.push(if stretch.to <= near_t { stretch } else { Stretch { to: near_t, to_normal: sphere_normal(near_t, 1.0), ..stretch } });
			}
			if stretch.to > far_t {
				beyond.push(if stretch.from >= far_t { stretch } else { Stretch { from: far_t, from_normal: sphere_normal(far_t, -1.0), ..stretch } });
			}
		}
		beyond
	}
}

/// The barriers a source volume sees: within the polygon's bounds and the reach's box (every ray stretch inside the volume is,
/// and so the source's triangle).
fn barriers_seen_by_source(scene: &Scene, volume: &SourceVolume, attenuation_multiplier: f64) -> Vec<SeenBarrier> {
	let [x, y, elevation] = volume.center;
	let bounds = [
		volume.bounds[0].max(x - volume.radius_xy) - 1.0,
		volume.bounds[1].max(y - volume.radius_xy) - 1.0,
		elevation - volume.radius_z - 1.0,
		volume.bounds[2].min(x + volume.radius_xy) + 1.0,
		volume.bounds[3].min(y + volume.radius_xy) + 1.0,
		elevation + volume.radius_z + 1.0,
	];
	let from = SeenFrom {
		x,
		y,
		elevation,
		type_index: volume.own_type,
		sight: SourceSight { radius: volume.radius_xy, external_radius: 0.0, attenuation_multiplier, use_threshold: true },
		active_levels: ActiveLevels::Every,
	};
	barriers_seen_from(scene, &from, &bounds)
}

/// Which source volumes a source raycast passes through: every one, or those restricting a type at or above a priority.
#[derive(Clone, Copy)]
pub enum SourceFilter {
	Every,
	Restricting { type_index: usize, priority: f64 },
}

/// The ray's spans through the scene's source volumes the filter lets in, within the range [t_min, t_max], by where they start.
pub fn spans_through_sources(scene: &Scene, origin: [f64; 3], destination: [f64; 3], filter: SourceFilter, is_above: bool, [t_min, t_max]: [f64; 2], attenuation_multiplier: f64) -> Vec<SourceSpan> {
	let segment_bounds = [origin[0].min(destination[0]), origin[1].min(destination[1]), origin[0].max(destination[0]), origin[1].max(destination[1])];
	let is_let_in = |volume: &SourceVolume| match filter {
		SourceFilter::Every => true,
		SourceFilter::Restricting { type_index, priority } => volume.types & (1u8 << type_index) != 0 && !(volume.priority < priority),
	};
	let is_reached = |volume: &SourceVolume| is_let_in(volume) && volume.overlaps_plan_box(segment_bounds);
	// the query's own type only matters for the barriers it runs into, and it runs into none: each volume is cut by what its own
	// type's barriers hide from it
	let type_index = match filter {
		SourceFilter::Every => 0,
		SourceFilter::Restricting { type_index, .. } => type_index,
	};
	// most rays reach no volume: they need no query set up
	if !scene.sources.iter().any(is_reached) {
		return Vec::new();
	}
	let options = QueryOptions {
		type_index,
		edge_direction_mode: EdgeDirectionMode::Normal,
		is_above,
		use_threshold: true,
		external_radius: 0.0,
		radius: f64::NAN,
		t_min,
		t_max,
		stop: false,
		all_barriers: false,
		containing: false,
		walls: false,
		regions: false,
		tokens: false,
		attenuation_multiplier,
		active_levels: None,
	};
	let Some(query) = Query::begin(scene, origin, destination, &options) else { return Vec::new() };
	let mut source_query = SourceQuery { query: &query, spans: Vec::new() };
	for (volume_index, volume) in scene.sources.iter().enumerate() {
		// before what it sees is worked out, which is cached but costly the first time after an upload
		if !is_reached(volume) {
			continue;
		}
		// a source with its walls off is cut by no barrier, as core's sweep for it takes no walls
		let seen = if volume.walls { scene.seen_by_source(volume_index, || barriers_seen_by_source(scene, volume, attenuation_multiplier)) } else { Default::default() };
		source_query.cross_source_volume(volume_index, volume, &seen);
	}
	let mut spans = source_query.spans;
	// by where they start, then in the sources' order
	spans.sort_by(|first, second| first.enter_t.total_cmp(&second.enter_t).then(first.volume.cmp(&second.volume)));
	spans
}
