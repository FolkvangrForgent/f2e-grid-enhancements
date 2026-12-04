//! scripts/crate/floors-codec.js and scripts/perception/floors/floors-worker.js call these.

use super::scene::with_scene;
use super::{push_paths, push_pieces, with_input, write_output};
use crate::floors::gather::{GatherQuery, SceneLevel, gather};
use crate::floors::lit_floors_with_drops;
use crate::geometry::{Path, intersection_shapes};
use crate::reader::Reader;

/// The gather query, laid out as flat f64s: slot, sourceX, sourceY, sourceElevation, type index, radius, externalRadius,
/// useThreshold, box minX, minY, maxX, maxY, attenuation multiplier, base elevation, the bottom and top of the source's level, active level
/// count (-1 for every level) then each index, scene level count then each: bottom, top, drawn (0 / 1), the source's priority, its sphere reach (pixels; infinite for none).
fn read_gather_query(reader: &mut Reader) -> (usize, GatherQuery) {
	let slot = reader.whole_number();
	let (sx, sy, sz) = (reader.next(), reader.next(), reader.next());
	let type_index = reader.whole_number();
	let radius = reader.next();
	let external_radius = reader.next();
	let use_threshold = reader.flag();
	let (min_x, min_y, max_x, max_y) = (reader.next(), reader.next(), reader.next(), reader.next());
	let attenuation_multiplier = reader.next();
	let base_elevation = reader.next();
	let level_bottom = reader.next();
	let level_top = reader.next();
	let requested_levels = reader.optional_indices();
	let level_count = reader.count();
	let scene_levels = (0..level_count).map(|_| SceneLevel { bottom: reader.next(), top: reader.next(), is_drawn: reader.flag() }).collect();
	let priority = reader.next();
	let sphere_reach = reader.next();
	let query = GatherQuery {
		sx,
		sy,
		sz,
		type_index,
		radius,
		external_radius,
		use_threshold,
		min_x,
		min_y,
		max_x,
		max_y,
		attenuation_multiplier,
		base_elevation,
		level_bottom,
		level_top,
		requested_levels,
		scene_levels,
		priority,
		sphere_reach,
	};
	(slot, query)
}

/// The lighting input for the source in the input buffer (read_gather_query), into the output buffer; returns how many f64s it
/// holds (none when the scene slot holds nothing).
#[unsafe(no_mangle)]
pub extern "C" fn gather_floors() -> usize {
	with_input(|input| {
		let (slot, query) = read_gather_query(&mut Reader::new(input));
		write_output(|output| {
			with_scene(slot, |scene| gather(scene, &query, output));
		})
	})
}

/// Lights the lighting input in the input buffer; returns how many f64s the output buffer holds: the lit paths, as a count,
/// then each path's point count and its coordinates; then the floors' drops (push_floor_drops).
#[unsafe(no_mangle)]
pub extern "C" fn lit_floors() -> usize {
	let (lit, floors) = with_input(lit_floors_with_drops);
	write_output(|output| {
		push_paths(output, &lit);
		push_floor_drops(output, &floors);
	})
}

/// Each floor's lit part with how far below the source it lies: a count, then for each its drop (pixels) as d, dx, dy (d + dx x
/// + dy y) and its paths. Floors in the same plane are one entry. The mesher reads them (crate::mesh::FloorDrop).
fn push_floor_drops(output: &mut Vec<f64>, floors: &[crate::floors::FloorLit]) {
	let mut planes: Vec<([f64; 3], Vec<Path>)> = Vec::new();
	for floor in floors {
		match planes.iter_mut().find(|(drop, _)| *drop == floor.drop) {
			Some((_, paths)) => paths.extend(floor.paths.iter().cloned()),
			None => planes.push((floor.drop, floor.paths.clone())),
		}
	}
	output.push(planes.len() as f64);
	for (drop, paths) in &planes {
		output.extend_from_slice(drop);
		push_paths(output, paths);
	}
}

/// Cuts a shape by lit floors: the input buffer holds the shape's paths, then the lit paths (each a count, then each path's
/// point count and coordinates). The output buffer gets the pieces of their intersection (push_pieces).
#[unsafe(no_mangle)]
pub extern "C" fn cut_to_lit() -> usize {
	let pieces = with_input(|input| {
		let mut reader = Reader::new(input);
		let shape = reader.paths();
		let lit = reader.paths();
		intersection_shapes(&shape, &lit)
	});
	write_output(|output| push_pieces(output, &pieces))
}
