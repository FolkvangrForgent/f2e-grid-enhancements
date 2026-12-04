//! Reads the lighting input that gather writes.

use super::input::{Floor, Horizontal, Prepared, SourceView, Vertical};
use super::occluders::Occluder;
use crate::barrier::rules::ELEVATION_HAIR;
use crate::geometry::{Box2, Path, Plane, bounding_box, on_side_of, union, union_of_areas};
use crate::reader::Reader;
use std::cell::RefCell;
use std::collections::HashMap;

/// Reads a lighting input buffer (laid out as SourceView says) into what is lit.
pub fn prepare(data: &[f64]) -> Prepared {
	let mut reader = Reader::new(data);
	let (sx, sy, sz) = (reader.next(), reader.next(), reader.next());
	let bounds = Box2 { min_x: reader.next(), min_y: reader.next(), max_x: reader.next(), max_y: reader.next() };
	let farthest = reader.next();
	let pixels_per_unit = reader.next();
	let vertical_count = reader.count();
	let verticals: Vec<Vertical> = (0..vertical_count)
		.map(|_| Vertical {
			ax: reader.next(),
			ay: reader.next(),
			bx: reader.next(),
			by: reader.next(),
			bottom: reader.next(),
			top: reader.next(),
			bottom_b: reader.next(),
			top_b: reader.next(),
			limited: reader.next() != 0.0,
			document: reader.next(),
			reach: reader.next(),
		})
		.collect();
	let horizontal_count = reader.count();
	let horizontals: Vec<Horizontal> = (0..horizontal_count)
		.map(|_| {
			let limited = reader.next() != 0.0;
			let document = reader.next();
			let reach = reader.next();
			let sloped = reader.next() != 0.0;
			let plane = Plane { a: reader.next(), b: reader.next(), c: reader.next() };
			let elevation = reader.next();
			let bounds = Box2 { min_x: reader.next(), min_y: reader.next(), max_x: reader.next(), max_y: reader.next() };
			let paths = reader.paths();
			Horizontal { limited, document, reach, plane: if sloped { Some(plane) } else { None }, elevation, bounds, paths }
		})
		.collect();
	// the floors at or below the source: flat ones by height, then each roof face, whole while the source is above
	// its plane, else cut to where it is at or below the source, and not below the base floor
	let base_elevation = reader.next();
	let mut floors: Vec<Floor> = Vec::new();
	let flat_count = reader.count();
	for _ in 0..flat_count {
		let height = reader.next();
		let area = union(&reader.paths());
		if !area.is_empty() {
			floors.push(Floor { plane: Plane { a: height, b: 0.0, c: 0.0 }, bounds: bounding_box(area.iter(), 0.0), area, document: -1.0, is_lit: true, own_solid: -1.0 });
		}
	}
	let face_count = reader.count();
	for _ in 0..face_count {
		let plane = Plane { a: reader.next(), b: reader.next(), c: reader.next() };
		let document = reader.next();
		let is_lit = reader.next() != 0.0;
		let is_convex_solid = reader.next() != 0.0;
		let paths = reader.paths();
		let is_above_plane = sz - plane.height(sx, sy) >= -ELEVATION_HAIR;
		let mut area = on_side_of(&paths, plane.b, plane.c, plane.a - base_elevation);
		// an unlit flat floor above the source (gather's hiding floors) is kept whole: it lights nothing, only hides what is beneath
		let is_hiding_floor = !is_lit && plane.b == 0.0 && plane.c == 0.0;
		if !is_above_plane && !is_hiding_floor {
			area = on_side_of(&area, -plane.b, -plane.c, sz + ELEVATION_HAIR - plane.a);
		}
		if area.is_empty() {
			continue;
		}
		let own_solid = if is_convex_solid && sz - plane.height(sx, sy) > ELEVATION_HAIR { document } else { -1.0 };
		floors.push(Floor { plane, bounds: bounding_box(area.iter(), 0.0), area, document, is_lit, own_solid });
	}
	let occluder_count = reader.count();
	let occluders: Vec<Occluder> = (0..occluder_count)
		.filter_map(|_| {
			let center = [reader.next(), reader.next(), reader.next()];
			let (radius_xy, radius_z) = (reader.next(), reader.next());
			let outline = reader.paths().into_iter().next().unwrap_or_default();
			Occluder::new(center, radius_xy, radius_z, &outline, pixels_per_unit)
		})
		.collect();
	let sphere_reach = reader.next();
	let scene = SourceView {
		sx,
		sy,
		sz,
		bounds,
		farthest,
		pixels_per_unit,
		vertical_directions: RefCell::new(vec![None; verticals.len()]),
		horizontal_directions: RefCell::new(vec![None; horizontals.len()]),
		verticals,
		horizontals,
		occluders,
		sphere_reach,
		polygons: RefCell::new(HashMap::new()),
	};
	let all_claimed: Vec<Path> = union_of_areas(floors.iter().map(|floor| floor.area.as_slice()));
	Prepared { scene, floors, base_elevation, all_claimed }
}
