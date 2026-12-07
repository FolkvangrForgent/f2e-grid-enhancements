use crate::barrier::distance::{distance_to_face, distance_to_side, distance_to_wall};
use crate::barrier::rules::{ELEVATION_HAIR, OUTRIGHT, Restriction, SourceSight, barrier_restriction_seen_from, restriction_seen_from};
use crate::geometry::Plane;
use crate::geometry::edges::{EDGE_END_X, EDGE_END_Y, EDGE_NORMAL_X, EDGE_NORMAL_Y, EDGE_STRIDE};
use crate::scene::roof::{roof_bends, roof_height};
use crate::scene::*;

/// A barrier seen from a source, with its restriction as seen from there.
pub struct SeenBarrier {
	pub primitive: usize,
	pub restriction: Restriction,
	pub shape: SeenShape,
}

pub enum SeenShape {
	/// a wall's elevation range or a stretch of a region side, standing from bottom to top at a and bottom_b to top_b at b; a door's
	/// state is read where it is used
	Vertical { ax: f64, ay: f64, bx: f64, by: f64, bottom: f64, top: f64, bottom_b: f64, top_b: f64, is_door: bool },
	/// a region face, lowered a hair (ELEVATION_HAIR); its edges are its primitive's
	Face { elevation: f64, plane: Option<Plane> },
}

pub struct SeenFrom {
	pub x: f64,
	pub y: f64,
	pub elevation: f64,
	pub type_index: usize,
	pub sight: SourceSight,
	pub active_levels: ActiveLevels,
}

/// What source shadows and the floor lighting are cut by, within bounds (minX, minY, minZ, maxX, maxY, maxZ).
pub fn barriers_seen_from(scene: &Scene, from: &SeenFrom, bounds: &[f64; 6]) -> Vec<SeenBarrier> {
	let pixels_per_unit = scene.pixels_per_unit;
	let type_bit = 1u8 << from.type_index;
	let (x, y, elevation) = (from.x, from.y, from.elevation);
	let mut seen = Vec::new();
	scene.static_bvh.visit_overlapping(bounds, type_bit | REGION_SIDE_MASK | REGION_FACE_MASK | REGION_SLOPE_MASK, &mut |primitive| match &scene.statics[primitive] {
		Primitive::Wall(wall) => {
			let sense = wall.senses[from.type_index];
			if sense == SENSE_NONE {
				return;
			}
			// one-way walls as for a ray from the source (Edge#orientPoint of the source is its direction)
			if wall.edge_direction != 0 {
				let orientation = (wall.start[1] - y) * (wall.end[0] - x) - (wall.start[0] - x) * (wall.end[1] - y);
				let side = if orientation == 0.0 {
					0
				} else if orientation < 0.0 {
					1
				} else {
					2
				};
				if side == wall.edge_direction {
					return;
				}
			}
			for range in &wall.elevation_ranges {
				if !from.active_levels.includes(range.level_index) {
					continue;
				}
				let mut distance = || distance_to_wall(wall.start, wall.end, range.bottom, range.top, x, y, elevation, pixels_per_unit);
				let Some(restriction) = restriction_seen_from(sense, wall.thresholds[from.type_index], wall.attenuation, &mut distance, &from.sight) else { continue };
				let shape = SeenShape::Vertical {
					ax: wall.start[0],
					ay: wall.start[1],
					bx: wall.end[0],
					by: wall.end[1],
					bottom: range.bottom,
					top: range.top,
					bottom_b: range.bottom,
					top_b: range.top,
					is_door: wall.is_door,
				};
				seen.push(SeenBarrier { primitive, restriction, shape });
			}
		}
		Primitive::Side(side) => {
			if side.barriers.is_empty() || !from.active_levels.includes_any(&side.level_indexes) {
				return;
			}
			let roof = side.roof.map(|roof| &scene.roofs[roof]);
			for edge in side.edges.as_chunks::<EDGE_STRIDE>().0.iter() {
				// outward normals: the source outside the side crosses it going in
				let is_entering = edge[EDGE_NORMAL_X] * (x - edge[0]) + edge[EDGE_NORMAL_Y] * (y - edge[1]) > 0.0;
				let mut distance = || distance_to_side(edge, side.bottom, side.top, roof, x, y, elevation, pixels_per_unit);
				let Some(restriction) = barrier_restriction_seen_from(&side.barriers, &scene.barriers, from.type_index, is_entering, &mut distance, &from.sight) else { continue };
				// A roofed region's side stands up to its roof, which bends where the side passes under a ridge or hip line: one entry for
				// each stretch between bends, so its top runs straight from one end to the other.
				let (ax, ay, bx, by) = (edge[0], edge[1], edge[EDGE_END_X], edge[EDGE_END_Y]);
				match roof {
					Some(roof) => {
						let bends = roof_bends(roof, ax, ay, bx, by);
						for pair in bends.windows(2) {
							let (from_x, from_y) = (ax + (bx - ax) * pair[0], ay + (by - ay) * pair[0]);
							let (to_x, to_y) = (ax + (bx - ax) * pair[1], ay + (by - ay) * pair[1]);
							let shape = SeenShape::Vertical {
								ax: from_x,
								ay: from_y,
								bx: to_x,
								by: to_y,
								bottom: side.bottom,
								top: roof_height(roof, from_x, from_y),
								bottom_b: side.bottom,
								top_b: roof_height(roof, to_x, to_y),
								is_door: false,
							};
							seen.push(SeenBarrier { primitive, restriction, shape });
						}
					}
					None => {
						let shape = SeenShape::Vertical { ax, ay, bx, by, bottom: side.bottom, top: side.top, bottom_b: side.bottom, top_b: side.top, is_door: false };
						seen.push(SeenBarrier { primitive, restriction, shape });
					}
				}
			}
		}
		Primitive::Face(face) => {
			if !from.active_levels.includes_any(&face.level_indexes) {
				return;
			}
			// core's surfaces restrict their types fully; barriers as for a ray from the source (going in through the top going down,
			// through the bottom going up; a flat region's face goes in going down)
			let face_elevation = face.elevation - ELEVATION_HAIR;
			let is_going_down = elevation > face.plane.map_or(face_elevation, |plane| plane.height(x, y) - ELEVATION_HAIR);
			let is_entering = if face.top > face.bottom { face.is_top == is_going_down } else { is_going_down };
			let restriction = if face.surfaces.iter().any(|surface| surface.types & type_bit != 0) {
				Some(OUTRIGHT)
			} else {
				let mut distance = || distance_to_face(&face.edges, face.elevation, face.plane, x, y, elevation, pixels_per_unit, 1.0, 0.0);
				barrier_restriction_seen_from(&face.barriers, &scene.barriers, from.type_index, is_entering, &mut distance, &from.sight)
			};
			if let Some(restriction) = restriction {
				let plane = face.plane.map(|plane| Plane { a: plane.a - ELEVATION_HAIR, ..plane });
				seen.push(SeenBarrier { primitive, restriction, shape: SeenShape::Face { elevation: face_elevation, plane } });
			}
		}
	});
	seen
}
