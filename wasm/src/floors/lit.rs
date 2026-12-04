//! Lights each floor where it is shown: every barrier between it and the source casts its shadow on it (shadows.rs), and what
//! the visibility polygon sees and no shadow hides is lit. The lit parts of all floors are united.

use super::input::{Floor, Prepared, SourceView};
use super::shadows::{FloorView, Kind, Shadows, add_face_shadows, add_wall_shadows};
use super::visibility::visibility_polygons;
use crate::geometry::*;
use crate::profile::timed;

/// The grid the united lit area is snapped to: a quarter of a pixel (see light's final union).
pub const SNAP_SCALE: f64 = 4.0;

/// A floor's lit part and how far below the source it lies there: `drop` (pixels) is drop[0] + drop[1] x + drop[2] y.
pub struct FloorLit {
	pub drop: [f64; 3],
	pub paths: Vec<Path>,
}

/// A source's lighting: every floor lit where it is shown, and the base floor everywhere no other floor is, united; with each
/// floor's own lit part (grown a hair, so neighbours overlap), for drawing its light by its distance in 3D.
pub fn light(prepared: &Prepared) -> (Vec<Path>, Vec<FloorLit>) {
	let Prepared { scene, floors, base_elevation, all_claimed } = prepared;
	let mut floors_lit = Vec::new();
	let mut add = |plane: Plane, lit: Vec<Path>| {
		if !lit.is_empty() {
			let drop = [(scene.sz - plane.a) * scene.pixels_per_unit, -plane.b * scene.pixels_per_unit, -plane.c * scene.pixels_per_unit];
			floors_lit.push(FloorLit { drop, paths: lit });
		}
	};
	for (floor_index, floor) in floors.iter().enumerate() {
		if !floor.is_lit {
			continue;
		}
		let shown = timed("floors: shown", || shown_part(floors, floor_index));
		if !shown.is_empty() {
			add(floor.plane, timed("lit_on (whole)", || lit_on(scene, floor.plane, &shown, floor.own_solid)));
		}
	}
	let box_path = path_from_box(&scene.bounds);
	let base_shown = if all_claimed.is_empty() { vec![box_path] } else { difference(&[box_path], all_claimed) };
	if !base_shown.is_empty() {
		let base = Plane { a: *base_elevation, b: 0.0, c: 0.0 };
		add(base, timed("base floor", || lit_on(scene, base, &base_shown, -1.0)));
	}
	// Every point snapped to a quarter of a pixel, so neighbouring floors' lit parts (worked out apart, their shared edges nearly
	// but not quite the same, each grown a hair) join without a hairline between them.
	let lit: Vec<Path> = floors_lit.iter().flat_map(|floor| floor.paths.iter().cloned()).collect();
	(timed("final union", || union_snapped(&lit, SNAP_SCALE)), floors_lit)
}

/// Where a floor is shown: where no other floor overlapping it is higher (the part of the other on its side of where their
/// planes meet). The faces of one roof never overlap, so they are not compared.
fn shown_part(floors: &[Floor], floor_index: usize) -> Vec<Path> {
	let floor = &floors[floor_index];
	let mut above: Vec<Vec<Path>> = Vec::new();
	for (other_index, other) in floors.iter().enumerate() {
		if other_index == floor_index || (floor.document >= 0.0 && other.document == floor.document) {
			continue;
		}
		let (first, second) = (&floor.bounds, &other.bounds);
		if second.min_x > first.max_x || second.max_x < first.min_x || second.min_y > first.max_y || second.max_y < first.min_y {
			continue;
		}
		let (alpha, beta, gamma) = (other.plane.b - floor.plane.b, other.plane.c - floor.plane.c, other.plane.a - floor.plane.a);
		if alpha == 0.0 && beta == 0.0 && gamma == 0.0 {
			if other_index < floor_index {
				above.push(other.area.clone());
			}
			continue;
		}
		// only where the two overlap matters: higher or lower all over it, the other is all or none of what is above there
		let overlap = path_from_box(&Box2 { min_x: first.min_x.max(second.min_x), min_y: first.min_y.max(second.min_y), max_x: first.max_x.min(second.max_x), max_y: first.max_y.min(second.max_y) });
		let sides: Vec<f64> = overlap.as_chunks::<2>().0.iter().map(|corner| alpha * corner[0] + beta * corner[1] + gamma).collect();
		if sides.iter().all(|&side| side < 0.0) {
			continue;
		}
		if sides.iter().all(|&side| side >= 0.0) {
			above.push(other.area.clone());
			continue;
		}
		above.push(on_side_of(&other.area, alpha, beta, gamma));
	}
	let above = union_of_areas(above.iter().map(Vec::as_slice));
	if above.is_empty() { floor.area.clone() } else { difference(&floor.area, &above) }
}

/// The lit part of a floor where it is shown.
fn lit_on(scene: &SourceView, plane: Plane, shown: &[Path], own_solid: f64) -> Vec<Path> {
	let view = FloorView::new(scene, plane, shown, own_solid);
	let mut shadows = Shadows::default();
	add_wall_shadows(&view, &mut shadows);
	add_face_shadows(&view, &mut shadows);
	add_occluder_shadows(&view, &mut shadows);
	let lit = lit_part(&view, shown, shadows);
	// a light or darkness casts onto the floor only within its sphere: where the sphere meets the floor's plane
	if !scene.sphere_reach.is_finite() || lit.is_empty() {
		return lit;
	}
	match reach_on_plane(scene.sx, scene.sy, view.drop, plane, scene.pixels_per_unit, scene.sphere_reach) {
		Some(reach) => intersection(&lit, &[reach]),
		None => Vec::new(),
	}
}

/// What the source volumes restricting the source's type hide of the floor (occluders.rs), as hole-free shadows.
fn add_occluder_shadows(view: &FloorView, shadows: &mut Shadows) {
	let scene = view.scene;
	if scene.occluders.is_empty() {
		return;
	}
	let source = [scene.sx, scene.sy, scene.sz * scene.pixels_per_unit];
	let between = Box2 { min_x: scene.sx.min(view.shown_box.min_x), min_y: scene.sy.min(view.shown_box.min_y), max_x: scene.sx.max(view.shown_box.max_x), max_y: scene.sy.max(view.shown_box.max_y) };
	for occluder in &scene.occluders {
		for shadow in occluder.shadows_on(source, view.plane, scene.pixels_per_unit, &view.shown_box, &between) {
			shadows.areas.push((vec![shadow], Kind::Normal, f64::INFINITY));
		}
	}
}

/// What of the floor where it is shown the visibility polygon sees and the shadows leave lit.
fn lit_part(view: &FloorView, shown: &[Path], shadows: Shadows) -> Vec<Path> {
	let FloorView { scene, plane, shown_box, drop, .. } = *view;
	let (sx, sy, bounds, pixels_per_unit) = (scene.sx, scene.sy, scene.bounds, scene.pixels_per_unit);
	// nothing stands between the floor and the source: all of it within the box is lit
	if shadows.is_empty() {
		let unshaded: Vec<Path> = shown.iter().filter_map(|path| clip_to_box(path, &bounds)).collect();
		return grown_direct(&unshaded);
	}
	let Shadows { normal_segments, limited_segments, attenuated_segments, areas } = shadows;
	let key: Vec<u64> =
		normal_segments.iter().chain([f64::NAN].iter()).chain(limited_segments.iter()).chain([f64::NAN].iter()).chain(attenuated_segments.iter()).map(|value| value.to_bits()).collect();
	let polygons = scene
		.polygons
		.borrow_mut()
		.entry(key)
		.or_insert_with(|| std::rc::Rc::new(timed("lit_on: visibility polygon", || visibility_polygons(sx, sy, &normal_segments, &limited_segments, &attenuated_segments, &bounds))))
		.clone();
	let visible = vec![with_winding(&polygons.visible, 1.0)];
	let visible_here: Vec<Path> = visible.iter().filter_map(|path| clip_to_box(path, &shown_box)).collect();
	let visible_shown = timed("lit_on: shown ∩ visible", || intersection(shown, &visible_here));
	if visible_shown.is_empty() {
		return Vec::new();
	}
	// Hole-free shadows (walls' quads) are safe to concatenate; one with holes (a floor's scaled region) is united on its own,
	// or a hole of it would cancel another shadow overlapping it.
	let mut normal: Vec<Path> = Vec::new();
	let mut normal_with_holes: Vec<Vec<Path>> = Vec::new();
	let mut limited: Vec<Vec<Path>> = Vec::new();
	// (a shadow whose box misses the visible part's is left out; the boolean operations below drop the rest cheaply)
	let visible_box = bounding_box(visible_shown.iter(), 0.0);
	for (shadow, kind, reach) in areas {
		let shadow_box = bounding_box(shadow.iter(), 0.0);
		if shadow_box.min_x > visible_box.max_x || shadow_box.max_x < visible_box.min_x || shadow_box.min_y > visible_box.max_y || shadow_box.max_y < visible_box.min_y {
			continue;
		}
		// an attenuated barrier only hides beyond its reach
		let shadow = match (reach.is_finite()).then(|| reach_on_plane(sx, sy, drop, plane, pixels_per_unit, reach)).flatten() {
			Some(reach_path) => difference(&shadow, &[reach_path]),
			None => shadow,
		};
		match kind {
			Kind::Limited => limited.push(shadow),
			Kind::Normal if shadow.iter().all(|path| signed_area(path) >= 0.0) => normal.extend(shadow),
			Kind::Normal => normal_with_holes.push(shadow),
		}
	}
	if !limited.is_empty() {
		let beyond_first_limited = if limited_segments.is_empty() { Vec::new() } else { difference(&visible, &[with_winding(&polygons.before_limited, 1.0)]) };
		limited.push(beyond_first_limited);
		normal_with_holes.push(covered_twice(&limited, &bounds));
	}
	// What the shadows hide of the visible part, then cut out of it. Only the floor's own box matters: the shadows (often reaching
	// across the whole box from the source) and the visible part are cut to it first, by plain clipping, so the boolean
	// operations see no more than the floor (non-zero, the intersection unites the shadows too). The shadows are not grown: a seam
	// of light left between two of them is a sliver the visualizer drops.
	let normal = if normal_with_holes.is_empty() { normal } else { union_of_areas(std::iter::once(normal.as_slice()).chain(normal_with_holes.iter().map(Vec::as_slice))) };
	let hidden = if normal.is_empty() {
		Vec::new()
	} else {
		let near: Vec<Path> = normal.iter().filter_map(|path| clip_to_box(path, &shown_box)).collect();
		timed("lit_on: shadows ∩ visible", || intersection(&near, &visible_here))
	};
	let lit = timed("lit_on: shown − hidden", || if hidden.is_empty() { visible_shown } else { difference(&visible_shown, &hidden) });
	// grown a hair (each corner moved out, no boolean operation), so neighbouring floors' lit parts overlap instead of leaving a
	// hairline between them; the union of all of them, snapped to a grid, settles the overlaps
	grown_direct(&lit)
}

/// The area where a sphere about the source (radius `reach`, pixels) meets the plane z = a + b x + c y, as a path (an ellipse; a
/// circle on a flat floor), or None where it misses the plane. `drop` is the source's height above the plane.
fn reach_on_plane(sx: f64, sy: f64, drop: f64, plane: Plane, pixels_per_unit: f64, reach: f64) -> Option<Path> {
	let slope = length_2d(plane.b, plane.c) * pixels_per_unit;
	let squared = reach * reach - (drop * pixels_per_unit).powi(2) / (1.0 + slope * slope);
	if !(squared > 0.0) {
		return None;
	}
	let across = squared.sqrt();
	let along = across / (1.0 + slope * slope).sqrt();
	if slope == 0.0 {
		return Some(circle_path(sx, sy, across));
	}
	let length = length_2d(plane.b, plane.c);
	let (ux, uy) = (plane.b / length, plane.c / length);
	let shift = (pixels_per_unit * slope * drop) / (1.0 + slope * slope);
	let (cx, cy) = (sx + ux * shift, sy + uy * shift);
	let count = ((std::f64::consts::TAU * across / 4.0).ceil() as usize).clamp(32, 512);
	let mut path = Vec::with_capacity(count * 2);
	for index in 0..count {
		let angle = std::f64::consts::TAU * index as f64 / count as f64;
		let (u, v) = (along * angle.cos(), across * angle.sin());
		path.push(cx + ux * u - uy * v);
		path.push(cy + uy * u + ux * v);
	}
	Some(path)
}
