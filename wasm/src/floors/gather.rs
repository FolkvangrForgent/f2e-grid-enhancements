//! A source's lighting input from the scene store: the floors at or below the source, and every barrier between them and
//! the source with its restriction as seen from there.

use crate::barrier::rules::{ELEVATION_HAIR, RestrictionKind, SourceSight};
use crate::barrier::seen::{SeenBarrier, SeenFrom, SeenShape, barriers_seen_from};
use crate::geometry::edges::{EDGE_END_X, EDGE_END_Y, EDGE_NORMAL_X, EDGE_NORMAL_Y, EDGE_STRIDE, crossing, is_point_inside_edges_toward};
use crate::geometry::{Path, Plane, bounding_box, difference, length_2d, signed_area, union, with_winding};
use crate::scene::*;
use std::collections::BTreeMap;

/// Unlit flat floors (on a level not drawn, or a region top not shown), merged per height so no one document stands for them,
/// are numbered past every document.
const UNLIT_FLOOR_DOCUMENT_BASE: f64 = 1e9;

pub struct SceneLevel {
	pub bottom: f64,
	pub top: f64,
	pub is_drawn: bool,
}

/// What a source's floor lighting is gathered for (ffi/floors.rs reads it): where the source is, its type and how far it
/// reaches, the box lit, the base floor, the top of the source's level, the levels it sees (None: every level) and the scene's
/// levels in order.
pub struct GatherQuery {
	pub sx: f64,
	pub sy: f64,
	pub sz: f64,
	pub type_index: usize,
	pub radius: f64,
	pub external_radius: f64,
	pub use_threshold: bool,
	pub min_x: f64,
	pub min_y: f64,
	pub max_x: f64,
	pub max_y: f64,
	pub attenuation_multiplier: f64,
	pub base_elevation: f64,
	/// the bottom of the source's level, the floor it is drawn on: floors above the source up to it still hide what is beneath
	/// them (a source replicated from a level below, perception/source-replicas.js, lights floors the viewed level covers)
	pub level_bottom: f64,
	pub level_top: f64,
	pub requested_levels: Option<Vec<i32>>,
	pub scene_levels: Vec<SceneLevel>,
	/// the source's priority: source volumes restricting its type below it do not occlude it
	pub priority: f64,
	/// a light's or darkness's radius (pixels), which it casts onto surfaces within in 3D; infinite for the rest
	pub sphere_reach: f64,
}

fn push_paths(output: &mut Vec<f64>, paths: &[Path]) {
	output.push(paths.len() as f64);
	for path in paths {
		output.push((path.len() / 2) as f64);
		output.extend_from_slice(path);
	}
}

/// The lighting input for a source (laid out as floors/input.rs's SourceView says), into `output`.
pub fn gather(scene: &Scene, query: &GatherQuery, output: &mut Vec<f64>) {
	let &GatherQuery {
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
		ref requested_levels,
		ref scene_levels,
		priority,
		sphere_reach,
	} = query;
	let active_levels = ActiveLevels::new(requested_levels.as_deref(), scene.level_count);
	// The shape is drawn on the source's level, with core drawing the maps of it and the levels it lists below it, as seen from
	// above: a floor at or above the level's top is over that view, so it is no floor of the shape at all (neither lit nor hiding
	// what is beneath it). It still blocks the source as a barrier where it has one, so beneath it is lit only where the source
	// reaches past it (through a stairwell).
	let is_on_undrawn_level = |height: f64| height >= level_top && !scene_levels.iter().find(|level| level.bottom <= height && height < level.top).is_some_and(|level| level.is_drawn);

	// Every point of the box is within this of the source, so no shadow needs to reach further; nor past the radius (core's sweep
	// keeps the shape within it, a radius of 0 being none).
	let box_reach = length_2d((sx - min_x).max(max_x - sx), (sy - min_y).max(max_y - sy));
	let farthest = (if radius > 0.0 { box_reach.min(radius) } else { box_reach }) + 1.0;

	// The floors at or below the source: flat ones by height (all of a height one floor), and each roof face on its own (the
	// lighting works out where each is a floor). Roof faces at any height: one can rise above the source and still be seen
	// from above its plane.
	let is_floor = |face: &RegionFace| (!face.surfaces.is_empty() || !face.barriers.is_empty()) && active_levels.includes_any(&face.level_indexes);
	let mut sloped: Vec<usize> = Vec::new();
	scene.static_bvh.visit_overlapping(&[min_x, min_y, base_elevation, max_x, max_y, f64::INFINITY], REGION_SLOPE_MASK, &mut |primitive| {
		if let Primitive::Face(face) = &scene.statics[primitive] {
			let lowest_height = || face.plane.map_or(face.elevation, |plane| face.paths.iter().flat_map(|path| path.chunks_exact(2).map(move |point| plane.height(point[0], point[1]))).fold(f64::INFINITY, f64::min));
			if is_floor(face) && !is_on_undrawn_level(lowest_height()) {
				sloped.push(primitive);
			}
		}
	});
	// by height (its bits as the key), each with its documents once; unlit ones (on a level not drawn, or a region top with Show
	// Top Surface off) still hide what is beneath them
	let mut flat_floors: BTreeMap<u64, Vec<i32>> = BTreeMap::new();
	let mut unlit_flat_floors: BTreeMap<u64, Vec<i32>> = BTreeMap::new();
	// Above the source, up to its level's floor: unlit, hiding the floors beneath from the level the shape is drawn on.
	let hiding_top = sz.max(level_bottom);
	scene.static_bvh.visit_overlapping(&[min_x, min_y, base_elevation, max_x, max_y, hiding_top + ELEVATION_HAIR], REGION_FACE_MASK, &mut |primitive| {
		let Primitive::Face(face) = &scene.statics[primitive] else { return };
		if !is_floor(face) || face.elevation < base_elevation || face.elevation - ELEVATION_HAIR > hiding_top {
			return;
		}
		if is_on_undrawn_level(face.elevation) {
			return;
		}
		let is_above_source = face.elevation - ELEVATION_HAIR > sz;
		let floors = if is_above_source || !face.is_shown { &mut unlit_flat_floors } else { &mut flat_floors };
		let documents = floors.entry(face.elevation.to_bits()).or_default();
		if !documents.contains(&face.document) {
			documents.push(face.document);
		}
	});

	// Every barrier that can shade a floor between the base floor and the source, up to the highest any roof face reaches (where
	// it is a floor can only be lower).
	let mut faces_top = sz;
	for &primitive in &sloped {
		let Primitive::Face(face) = &scene.statics[primitive] else { continue };
		let Some(plane) = face.plane else { continue };
		let bounds = bounding_box(face.paths.iter(), 0.0);
		for (x, y) in [(bounds.min_x, bounds.min_y), (bounds.max_x, bounds.min_y), (bounds.min_x, bounds.max_y), (bounds.max_x, bounds.max_y)] {
			faces_top = faces_top.max(plane.height(x, y));
		}
	}
	let from = SeenFrom { x: sx, y: sy, elevation: sz, type_index, sight: SourceSight { radius, external_radius, attenuation_multiplier, use_threshold }, active_levels: active_levels.clone() };
	let seen = barriers_seen_from(scene, &from, &[min_x, min_y, base_elevation.min(sz - 1.0), max_x, max_y, faces_top + ELEVATION_HAIR]);
	let is_open_door = |barrier: &SeenBarrier| matches!(barrier.shape, SeenShape::Vertical { is_door: true, .. }) && matches!(&scene.statics[barrier.primitive], Primitive::Wall(wall) if wall.is_open);
	let verticals: Vec<&SeenBarrier> = seen.iter().filter(|barrier| matches!(barrier.shape, SeenShape::Vertical { .. }) && !is_open_door(barrier)).collect();
	let horizontals: Vec<&SeenBarrier> = seen.iter().filter(|barrier| matches!(barrier.shape, SeenShape::Face { .. })).collect();
	let region_area = |document: i32| scene.region_area(document);

	// A sloped floor whose plane runs above the source is seen only through its own face; one that blocks the source outright
	// leaves it all dark (from beside a cone, the faces sloping away), with no shadows to work out.
	let is_seen_only_through_itself = |primitive: usize, plane: Plane| {
		if sz >= plane.height(sx, sy) - ELEVATION_HAIR {
			return false;
		}
		horizontals
			.iter()
			.find(|horizontal| horizontal.primitive == primitive)
			.is_some_and(|horizontal| horizontal.restriction.kind == RestrictionKind::Normal && horizontal.restriction.reach == f64::INFINITY)
	};

	output.extend_from_slice(&[sx, sy, sz, min_x, min_y, max_x, max_y, farthest, scene.pixels_per_unit, verticals.len() as f64]);
	for barrier in &verticals {
		let SeenShape::Vertical { ax, ay, bx, by, bottom, top, bottom_b, top_b, .. } = barrier.shape else { continue };
		let document = primitive_document(&scene.statics[barrier.primitive]);
		output.extend_from_slice(&[ax, ay, bx, by, bottom, top, bottom_b, top_b, (barrier.restriction.kind == RestrictionKind::Limited) as u8 as f64, document as f64, barrier.restriction.reach]);
	}
	output.push(horizontals.len() as f64);
	for barrier in &horizontals {
		let SeenShape::Face { elevation, plane } = barrier.shape else { continue };
		let Primitive::Face(face) = &scene.statics[barrier.primitive] else { continue };
		let bounds = scene.static_bvh.primitive_box(barrier.primitive);
		let plane_values = plane.map_or([0.0; 3], |plane| [plane.a, plane.b, plane.c]);
		output.extend_from_slice(&[(barrier.restriction.kind == RestrictionKind::Limited) as u8 as f64, face.document as f64, barrier.restriction.reach, plane.is_some() as u8 as f64]);
		output.extend_from_slice(&plane_values);
		output.extend_from_slice(&[elevation, bounds[0], bounds[1], bounds[3], bounds[4]]);
		if plane.is_some() { push_paths(output, &face.paths) } else { push_paths(output, region_area(face.document)) }
	}
	output.push(base_elevation);
	output.push(flat_floors.len() as f64);
	for (height, documents) in &flat_floors {
		output.push(f64::from_bits(*height));
		let areas: Vec<Path> = documents.iter().flat_map(|&document| region_area(document).iter().cloned()).collect();
		push_paths(output, &areas);
	}
	output.push((sloped.len() + unlit_flat_floors.len()) as f64);
	for &primitive in &sloped {
		let Primitive::Face(face) = &scene.statics[primitive] else { continue };
		let Some(plane) = face.plane else { continue };
		// a roof not shown (Reveal Top off) is still the floor there, but never lit: left out, unexplored
		let is_lit = face.is_shown && !is_seen_only_through_itself(primitive, plane);
		output.extend_from_slice(&[plane.a, plane.b, plane.c, face.document as f64, is_lit as u8 as f64, face.is_convex_solid as u8 as f64]);
		push_paths(output, &face.paths);
	}
	// flat, as faces of their own so they can be unlit; one per height, as faces of one document are never compared
	for (position, (height, documents)) in unlit_flat_floors.iter().enumerate() {
		let areas: Vec<Path> = documents.iter().flat_map(|&document| region_area(document).iter().cloned()).collect();
		output.extend_from_slice(&[f64::from_bits(*height), 0.0, 0.0, UNLIT_FLOOR_DOCUMENT_BASE + position as f64, 0.0, 0.0]);
		push_paths(output, &union(&areas));
	}
	// the source volumes restricting the source's type at or above its priority (core's source edges: a light's are a hair
	// lower), over the box, that the source is not inside: a ray from inside one is not stopped by it
	let type_bit = 1u8 << type_index;
	let box_2d = [min_x, min_y, max_x, max_y];
	let occluders: Vec<(&SourceVolume, Path)> = scene
		.sources
		.iter()
		.filter(|volume| volume.types & type_bit != 0 && !(volume.priority < priority) && volume.overlaps_plan_box(box_2d) && !holds(volume, sx, sy, sz))
		.filter_map(|volume| cut_outline(volume).map(|outline| (volume, outline)))
		.collect();
	output.push(occluders.len() as f64);
	for (volume, outline) in occluders {
		let radius_z = if volume.reach == SourceReach::Unbounded { f64::INFINITY } else { volume.radius_z };
		output.extend_from_slice(&[volume.center[0], volume.center[1], volume.center[2], volume.radius_xy, radius_z]);
		push_paths(output, &[outline]);
	}
	output.push(sphere_reach);
}

/// Whether a source volume holds the point: within its reach and its outline.
fn holds(volume: &SourceVolume, x: f64, y: f64, elevation: f64) -> bool {
	let [cx, cy, cz] = volume.center;
	let within_reach = match volume.reach {
		SourceReach::Unbounded => true,
		SourceReach::Sphere => {
			let (dx, dy, dz) = ((x - cx) / volume.radius_xy, (y - cy) / volume.radius_xy, (elevation - cz) / volume.radius_z);
			dx * dx + dy * dy + dz * dz <= 1.0
		}
		SourceReach::Cylinder => (x - cx).hypot(y - cy) <= volume.radius_xy && (elevation - cz).abs() <= volume.radius_z,
	};
	within_reach && is_point_inside_edges_toward(&volume.edges, x, y, 1.0, 0.37, 1.0) && !is_cut_off(volume, x, y)
}

// Another source's edge cuts a volume one way, as the raycast has it (raycast/sources.rs): seen from the volume's centre on its
// outer side, it hides what is behind it, at every elevation.
fn cutting_edges(volume: &SourceVolume) -> impl Iterator<Item = (f64, f64, f64, f64)> + '_ {
	let [cx, cy, _] = volume.center;
	volume.occluders.iter().flat_map(|occluder| occluder.edges.chunks_exact(EDGE_STRIDE)).filter_map(move |edge| {
		let faces_centre = edge[EDGE_NORMAL_X] * (cx - edge[0]) + edge[EDGE_NORMAL_Y] * (cy - edge[1]) > 0.0;
		faces_centre.then_some((edge[0], edge[1], edge[EDGE_END_X], edge[EDGE_END_Y]))
	})
}

/// Whether another source's edge hides the plan point from the volume's centre.
fn is_cut_off(volume: &SourceVolume, x: f64, y: f64) -> bool {
	let [cx, cy, _] = volume.center;
	cutting_edges(volume).any(|(ax, ay, bx, by)| crossing(cx, cy, x, y, ax, ay, bx, by).is_some_and(|hit| (0.0..=1.0).contains(&hit.t)))
}

/// The volume's plan outline less what the cutting edges hide from its centre: still star-shaped about it, so one path (the
/// largest piece, should rounding leave slivers); None when nothing is left.
fn cut_outline(volume: &SourceVolume) -> Option<Path> {
	let outline: Path = volume.edges.chunks_exact(EDGE_STRIDE).flat_map(|edge| [edge[0], edge[1]]).collect();
	if volume.occluders.is_empty() {
		return Some(outline);
	}
	let [cx, cy, _] = volume.center;
	let [min_x, min_y, max_x, max_y] = volume.bounds;
	// past the outline from anywhere on it
	let far = 2.0 * (max_x - min_x).hypot(max_y - min_y) + (cx - min_x).abs().max((cx - max_x).abs()) + (cy - min_y).abs().max((cy - max_y).abs());
	let beyond = |x: f64, y: f64| {
		let length = (x - cx).hypot(y - cy).max(1e-6);
		[x + (x - cx) * far / length, y + (y - cy) * far / length]
	};
	let shadows: Vec<Path> = cutting_edges(volume)
		.filter(|&(ax, ay, bx, by)| !(ax.max(bx) < min_x || ax.min(bx) > max_x || ay.max(by) < min_y || ay.min(by) > max_y))
		.map(|(ax, ay, bx, by)| {
			let ([fax, fay], [fbx, fby]) = (beyond(ax, ay), beyond(bx, by));
			with_winding(&[ax, ay, bx, by, fbx, fby, fax, fay], 1.0)
		})
		.collect();
	difference(&[with_winding(&outline, 1.0)], &shadows).into_iter().filter(|path| path.len() >= 6).max_by(|first, second| signed_area(first).abs().total_cmp(&signed_area(second).abs()))
}

fn primitive_document(primitive: &Primitive) -> i32 {
	match primitive {
		Primitive::Wall(wall) => wall.document,
		Primitive::Side(side) => side.document,
		Primitive::Face(face) => face.document,
	}
}
