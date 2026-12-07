//! The shadows the barriers between a floor and the source cast on the floor, projected from the source: walls' elevation ranges
//! and stretches of region sides (wall shadows), and region faces (face shadows). A barrier reaching the source's own height
//! hides everything beyond it, which the visibility polygon's segments say; any other shadow is an area.

use super::input::{SourceView, Vertical};
use crate::barrier::rules::ELEVATION_HAIR;
use crate::geometry::*;

/// How near a barrier is taken to be at the nearest (pixels), for how far its shadow must reach.
const NEAREST: f64 = 1e-3;

pub enum Kind {
	Normal,
	Limited,
}

impl Kind {
	fn of(is_limited: bool) -> Kind {
		if is_limited { Kind::Limited } else { Kind::Normal }
	}
}

/// A floor where it is shown, as the source sees it: what every barrier's shadow on it is worked out from.
#[derive(Clone, Copy)]
pub struct FloorView<'a> {
	pub scene: &'a SourceView,
	pub plane: Plane,
	/// around where the floor is shown, padded a pixel
	pub shown_box: Box2,
	is_flat: bool,
	/// how far the farthest corner of shown_box is from the source, in plan
	shown_reach: f64,
	/// the directions of shown_box from the source (None on a flat floor)
	shown_directions: Option<Directions>,
	/// around the source and shown_box: a barrier whose box misses it shades nothing shown
	between: Box2,
	/// the region whose faces and sides are passed over, or -1
	own_solid: f64,
	/// the source's height above the floor's plane, negative below it
	pub drop: f64,
	is_eye_level: bool,
	/// 1 with the source above the plane, -1 below it
	side: f64,
	depth: f64,
}

impl<'a> FloorView<'a> {
	pub fn new(scene: &'a SourceView, plane: Plane, shown: &[Path], own_solid: f64) -> FloorView<'a> {
		let (sx, sy) = (scene.sx, scene.sy);
		let shown_box = bounding_box(shown.iter(), 1.0);
		let is_flat = plane.b == 0.0 && plane.c == 0.0;
		let shown_reach = length_2d((shown_box.min_x - sx).abs().max((shown_box.max_x - sx).abs()), (shown_box.min_y - sy).abs().max((shown_box.max_y - sy).abs()));
		let shown_directions = if is_flat { None } else { directions_to(sx, sy, &path_from_box(&shown_box)) };
		let between = Box2 { min_x: sx.min(shown_box.min_x), min_y: sy.min(shown_box.min_y), max_x: sx.max(shown_box.max_x), max_y: sy.max(shown_box.max_y) };
		let drop = scene.sz - plane.height(sx, sy);
		let side = if drop < 0.0 { -1.0 } else { 1.0 };
		FloorView { scene, plane, shown_box, is_flat, shown_reach, shown_directions, between, own_solid, drop, is_eye_level: drop.abs() <= ELEVATION_HAIR, side, depth: drop.abs() }
	}

	pub fn is_between(&self, bounds: &Box2) -> bool {
		self.between.overlaps(bounds)
	}

	/// How far a point at height z on a ray from the source is scaled from the source to where the ray meets a flat floor.
	fn factor_at(&self, z: f64) -> f64 {
		self.drop / (self.scene.sz - z)
	}

	/// An attenuated barrier lets the source through within its reach: a sphere, which meets a flat floor in a circle this wide.
	fn reach_on_floor(&self, reach: f64) -> f64 {
		(reach * reach - (self.drop * self.scene.pixels_per_unit).powi(2)).max(0.0).sqrt()
	}
}

/// The shadows cast on a floor: the visibility polygon's segments, by kind, and areas, each with its kind and its barrier's
/// reach (infinite unless attenuated).
#[derive(Default)]
pub struct Shadows {
	pub normal_segments: Vec<f64>,
	pub limited_segments: Vec<f64>,
	/// [ax, ay, bx, by, reach on the floor, ...]: attenuated ones only hide beyond their reach
	pub attenuated_segments: Vec<f64>,
	pub areas: Vec<(Vec<Path>, Kind, f64)>,
}

impl Shadows {
	fn segments(&mut self, is_limited: bool) -> &mut Vec<f64> {
		if is_limited { &mut self.limited_segments } else { &mut self.normal_segments }
	}

	fn add_area(&mut self, paths: Vec<Option<Path>>, kind: Kind, reach: f64) {
		let shadow: Vec<Path> = paths.into_iter().flatten().collect();
		if !shadow.is_empty() {
			self.areas.push((shadow, kind, reach));
		}
	}

	pub fn is_empty(&self) -> bool {
		self.normal_segments.is_empty() && self.limited_segments.is_empty() && self.attenuated_segments.is_empty() && self.areas.is_empty()
	}
}

/// Every vertical barrier's shadow: walls' elevation ranges and stretches of region sides.
pub fn add_wall_shadows(view: &FloorView, shadows: &mut Shadows) {
	for (index, vertical) in view.scene.verticals.iter().enumerate() {
		if vertical.document == view.own_solid {
			continue;
		}
		if !view.is_between(&Box2 { min_x: vertical.ax.min(vertical.bx), min_y: vertical.ay.min(vertical.by), max_x: vertical.ax.max(vertical.bx), max_y: vertical.ay.max(vertical.by) }) {
			continue;
		}
		let is_sloped = !view.is_flat || vertical.bottom_b != vertical.bottom || vertical.top_b != vertical.top;
		if is_sloped {
			add_sloped_wall_shadow(view, index, vertical, shadows);
		} else {
			add_upright_wall_shadow(view, vertical, shadows);
		}
	}
}

/// A barrier whose bottom or top slopes along it (a region side under a roof), or any barrier over a sloped floor: worked out
/// across it (s, from 0 at a to 1 at b) and by height above the floor's plane toward the source (d), then projected.
fn add_sloped_wall_shadow(view: &FloorView, index: usize, vertical: &Vertical, shadows: &mut Shadows) {
	let FloorView { scene, plane, shown_box, shown_reach, shown_directions, drop, is_eye_level, side, depth, .. } = *view;
	let (sx, sy, bounds, farthest) = (scene.sx, scene.sy, scene.bounds, scene.farthest);
	let (ax, ay, bx, by) = (vertical.ax, vertical.ay, vertical.bx, vertical.by);
	let distance = distance_to_segment(sx, sy, ax, ay, bx, by);
	if distance > shown_reach {
		return;
	}
	let toward = if is_eye_level { 1.0 } else { side };
	let (height_at_a, height_at_b) = (plane.height(ax, ay), plane.height(bx, by));
	let bottom_at_a = toward * (vertical.bottom - ELEVATION_HAIR - height_at_a);
	let top_at_a = toward * (vertical.top - ELEVATION_HAIR - height_at_a);
	let bottom_at_b = toward * (vertical.bottom_b - ELEVATION_HAIR - height_at_b);
	let top_at_b = toward * (vertical.top_b - ELEVATION_HAIR - height_at_b);
	let ends = [bottom_at_a, top_at_a, bottom_at_b, top_at_b];
	if !is_eye_level && (ends.iter().cloned().fold(f64::NEG_INFINITY, f64::max) <= 0.0 || ends.iter().cloned().fold(f64::INFINITY, f64::min) >= depth) {
		return;
	}
	if !directions_meet(shown_directions, scene.vertical_directions(index)) {
		return;
	}
	let max_factor = farthest / distance.max(NEAREST);
	if is_eye_level {
		let (mut from, mut to) = (0.0f64, 1.0f64);
		let mut keep = |at_a: f64, at_b: f64, is_below: bool| {
			let (start_ok, end_ok) = if is_below { (at_a <= drop, at_b <= drop) } else { (at_a > drop, at_b > drop) };
			if start_ok && end_ok {
				return;
			}
			if !start_ok && !end_ok {
				from = 1.0;
				to = 0.0;
				return;
			}
			let crossing = if at_a.is_finite() && at_b.is_finite() {
				(drop - at_a) / (at_b - at_a)
			} else if start_ok {
				1.0
			} else {
				0.0
			};
			if start_ok { to = to.min(crossing) } else { from = from.max(crossing) }
		};
		keep(bottom_at_a, bottom_at_b, true);
		keep(top_at_a, top_at_b, false);
		if !(to > from) {
			return;
		}
		let (from_x, from_y, to_x, to_y) = (ax + (bx - ax) * from, ay + (by - ay) * from, ax + (bx - ax) * to, ay + (by - ay) * to);
		if vertical.reach.is_infinite() {
			shadows.segments(vertical.limited).extend_from_slice(&[from_x, from_y, to_x, to_y]);
		} else {
			shadows.add_area(vec![segment_shadow(sx, sy, from_x, from_y, to_x, to_y, 1.0, max_factor, &bounds)], Kind::of(vertical.limited), vertical.reach);
		}
		return;
	}
	let far_d = depth * (1.0 - 1.0 / max_factor);
	let (mut below, mut beyond) = (-2.0f64, far_d + 2.0);
	for d in ends {
		if !d.is_finite() {
			continue;
		}
		below = below.min(d - 1.0);
		beyond = beyond.max(d + 1.0);
	}
	let clamp = |d: f64| {
		if d.is_finite() {
			d
		} else if d > 0.0 {
			beyond
		} else {
			below
		}
	};
	let mut corners = vec![0.0, clamp(bottom_at_a), 1.0, clamp(bottom_at_b), 1.0, clamp(top_at_b), 0.0, clamp(top_at_a)];
	for (bound, sign) in [(0.0, 1.0), (far_d, -1.0)] {
		let mut kept = Vec::with_capacity(corners.len() + 4);
		let count = corners.len();
		let mut index = 0;
		while index < count {
			let next = (index + 2) % count;
			let (s, d, next_s, next_d) = (corners[index], corners[index + 1], corners[next], corners[next + 1]);
			let inside = sign * (d - bound) >= 0.0;
			if inside {
				kept.push(s);
				kept.push(d);
			}
			if inside != (sign * (next_d - bound) >= 0.0) {
				kept.push(s + ((next_s - s) * (bound - d)) / (next_d - d));
				kept.push(bound);
			}
			index += 2;
		}
		corners = kept;
		if corners.len() < 6 {
			return;
		}
	}
	let mut projected = Vec::with_capacity(corners.len());
	for corner in corners.as_chunks::<2>().0 {
		let (s, d) = (corner[0], corner[1]);
		let factor = depth / (depth - d);
		projected.push(sx + (ax + (bx - ax) * s - sx) * factor);
		projected.push(sy + (ay + (by - ay) * s - sy) * factor);
	}
	if bottom_at_a.max(top_at_a) >= depth && bottom_at_b.max(top_at_b) >= depth && vertical.reach.is_infinite() {
		// its near side: the edges not at the far bound nor along its ends
		let count = corners.len();
		let mut index = 0;
		while index < count {
			let next = (index + 2) % count;
			let (s, d, next_s, next_d) = (corners[index], corners[index + 1], corners[next], corners[next + 1]);
			if !((d == far_d && next_d == far_d) || (s == next_s && (s == 0.0 || s == 1.0))) {
				shadows.segments(vertical.limited).extend_from_slice(&[projected[index], projected[index + 1], projected[next], projected[next + 1]]);
			}
			index += 2;
		}
		return;
	}
	let projected_box = bounding_box([&projected], 0.0);
	if projected_box.max_x < shown_box.min_x || projected_box.min_x > shown_box.max_x || projected_box.max_y < shown_box.min_y || projected_box.min_y > shown_box.max_y {
		return;
	}
	shadows.add_area(vec![clip_to_box(&with_winding(&projected, 1.0), &bounds)], Kind::of(vertical.limited), vertical.reach);
}

/// A barrier standing straight from a level bottom to a level top over a flat floor: the band of the floor between where rays
/// over its top and under its bottom come down, scaled from the source.
fn add_upright_wall_shadow(view: &FloorView, vertical: &Vertical, shadows: &mut Shadows) {
	let FloorView { scene, plane, shown_box, is_eye_level, .. } = *view;
	let (sx, sy, sz, bounds, farthest) = (scene.sx, scene.sy, scene.sz, scene.bounds, scene.farthest);
	let floor_height = plane.a;
	let (ax, ay, bx, by) = (vertical.ax, vertical.ay, vertical.bx, vertical.by);
	let (bottom, top) = (vertical.bottom - ELEVATION_HAIR, vertical.top - ELEVATION_HAIR);
	let max_factor = farthest / distance_to_segment(sx, sy, ax, ay, bx, by).max(NEAREST);
	let (near, far);
	if is_eye_level {
		if !(bottom <= sz && top > sz) {
			return;
		}
		near = 1.0;
		far = f64::INFINITY;
	} else {
		let (low, high) = (bottom.max(floor_height), top.min(sz));
		if !(high > low) {
			return;
		}
		near = if bottom <= floor_height { 1.0 } else { view.factor_at(low) };
		far = if top >= sz { f64::INFINITY } else { view.factor_at(high) };
	}
	if !(near < max_factor) {
		return;
	}
	if far == f64::INFINITY {
		let segment = [sx + (ax - sx) * near, sy + (ay - sy) * near, sx + (bx - sx) * near, sy + (by - sy) * near];
		if vertical.reach.is_infinite() {
			shadows.segments(vertical.limited).extend_from_slice(&segment);
		} else {
			shadows.attenuated_segments.extend_from_slice(&segment);
			shadows.attenuated_segments.push(view.reach_on_floor(vertical.reach));
		}
		return;
	}
	let reach = far.min(max_factor);
	let xs = [sx + (ax - sx) * near, sx + (bx - sx) * near, sx + (ax - sx) * reach, sx + (bx - sx) * reach];
	let ys = [sy + (ay - sy) * near, sy + (by - sy) * near, sy + (ay - sy) * reach, sy + (by - sy) * reach];
	let (min_x, max_x) = (xs.iter().cloned().fold(f64::INFINITY, f64::min), xs.iter().cloned().fold(f64::NEG_INFINITY, f64::max));
	let (min_y, max_y) = (ys.iter().cloned().fold(f64::INFINITY, f64::min), ys.iter().cloned().fold(f64::NEG_INFINITY, f64::max));
	if max_x < shown_box.min_x || min_x > shown_box.max_x || max_y < shown_box.min_y || min_y > shown_box.max_y {
		return;
	}
	shadows.add_area(vec![segment_shadow(sx, sy, ax, ay, bx, by, near, reach, &bounds)], Kind::of(vertical.limited), vertical.reach);
}

/// Every horizontal barrier's shadow: region faces, flat or sloped.
pub fn add_face_shadows(view: &FloorView, shadows: &mut Shadows) {
	if view.is_eye_level {
		add_face_shadows_at_eye_level(view, shadows);
	} else {
		add_face_shadows_from_off_the_floor(view, shadows);
	}
}

/// A face standing across the source's rays where it meets the plane through the source hides everything beyond that line.
fn add_face_shadows_at_eye_level(view: &FloorView, shadows: &mut Shadows) {
	let FloorView { scene, plane, is_flat, shown_directions, drop, own_solid, .. } = *view;
	let (sx, sy, bounds, farthest) = (scene.sx, scene.sy, scene.bounds, scene.farthest);
	for (index, horizontal) in scene.horizontals.iter().enumerate() {
		if (is_flat && horizontal.plane.is_none()) || horizontal.document == own_solid || !view.is_between(&horizontal.bounds) || !directions_meet(shown_directions, scene.horizontal_directions(index))
		{
			continue;
		}
		let face = horizontal.plane.unwrap_or(Plane { a: horizontal.elevation, b: 0.0, c: 0.0 });
		let segments = line_inside(&horizontal.paths, face.b - plane.b, face.c - plane.c, face.a - plane.a - drop);
		if horizontal.reach.is_infinite() {
			shadows.segments(horizontal.limited).extend_from_slice(&segments);
			continue;
		}
		for segment in segments.as_chunks::<4>().0 {
			let [ax, ay, bx, by] = *segment;
			let max_factor = farthest / distance_to_segment(sx, sy, ax, ay, bx, by).max(NEAREST);
			shadows.add_area(vec![segment_shadow(sx, sy, ax, ay, bx, by, 1.0, max_factor, &bounds)], Kind::of(horizontal.limited), horizontal.reach);
		}
	}
}

/// With the source above or below the floor, a face between them shades the floor with its outline projected from the source
/// (on a flat floor, a flat face's region scaled from the source).
fn add_face_shadows_from_off_the_floor(view: &FloorView, shadows: &mut Shadows) {
	let FloorView { scene, plane, is_flat, shown_directions, side, depth, own_solid, .. } = *view;
	let (sx, sy, sz, bounds, farthest) = (scene.sx, scene.sy, scene.sz, scene.bounds, scene.farthest);
	let floor_height = plane.a;
	for (index, horizontal) in scene.horizontals.iter().enumerate() {
		if horizontal.document == own_solid || !view.is_between(&horizontal.bounds) {
			continue;
		}
		if is_flat && horizontal.plane.is_none() {
			if !(horizontal.elevation > floor_height && horizontal.elevation < sz) {
				continue;
			}
			let factor = view.factor_at(horizontal.elevation).min(farthest);
			let scaled: Vec<Option<Path>> = horizontal
				.paths
				.iter()
				.map(|path| {
					let scaled: Path = path.as_chunks::<2>().0.iter().flat_map(|point| [sx + (point[0] - sx) * factor, sy + (point[1] - sy) * factor]).collect();
					clip_to_box(&scaled, &bounds)
				})
				.collect();
			shadows.add_area(scaled, Kind::of(horizontal.limited), horizontal.reach);
			continue;
		}
		if !directions_meet(shown_directions, scene.horizontal_directions(index)) {
			continue;
		}
		let face = horizontal.plane.unwrap_or(Plane { a: horizontal.elevation, b: 0.0, c: 0.0 });
		let face_below_source = sz - face.height(sx, sy);
		if face_below_source.abs() <= (2.0 * ELEVATION_HAIR).max(depth / farthest) && is_point_inside_toward(&horizontal.paths, sx, sy, 1.0, 0.37) {
			let toward = if face_below_source >= 0.0 { 1.0 } else { -1.0 };
			let part = on_side_of(&[path_from_box(&bounds)], toward * (face.b - plane.b), toward * (face.c - plane.c), toward * (face.a - plane.a));
			shadows.add_area(part.into_iter().map(Some).collect(), Kind::of(horizontal.limited), horizontal.reach);
			continue;
		}
		let (alpha, beta, gamma) = (side * (face.b - plane.b), side * (face.c - plane.c), side * (face.a - plane.a));
		let far_d = depth * (1.0 - 1.0 / farthest);
		let part = cut_to_slab(&horizontal.paths, alpha, beta, gamma, far_d);
		if part.is_empty() {
			continue;
		}
		let turned_over = depth < alpha * sx + beta * sy + gamma;
		let projected: Vec<Option<Path>> = part
			.iter()
			.map(|path| {
				let on_floor: Path = path
					.as_chunks::<2>()
					.0
					.iter()
					.flat_map(|point| {
						let factor = depth / (depth - (alpha * point[0] + beta * point[1] + gamma).max(0.0));
						[sx + (point[0] - sx) * factor, sy + (point[1] - sy) * factor]
					})
					.collect();
				let on_floor = if turned_over { with_winding(&on_floor, -signed_area(&on_floor).signum()) } else { on_floor };
				clip_to_box(&on_floor, &bounds)
			})
			.collect();
		shadows.add_area(projected, Kind::of(horizontal.limited), horizontal.reach);
	}
}
