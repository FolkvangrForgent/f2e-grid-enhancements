//! How far a source is from a barrier in 3D (pixels), for thresholds and attenuation.

use crate::geometry::edges::{EDGE_END_X, EDGE_END_Y, EDGE_STRIDE, distance_to_edges, is_point_inside_edges_toward};
use crate::geometry::{Plane, distance_to_segment, length_2d, length_3d};
use crate::scene::Roof;
use crate::scene::roof::roof_height;

pub fn distance_to_wall(start: [f64; 2], end: [f64; 2], bottom: f64, top: f64, x: f64, y: f64, elevation: f64, pixels_per_unit: f64) -> f64 {
	let vertical_gap = (bottom - elevation).max(elevation - top).max(0.0) * pixels_per_unit;
	length_2d(distance_to_segment(x, y, start[0], start[1], end[0], end[1]), vertical_gap)
}

/// (dx, dy) settles a point exactly on the outline (see is_point_inside_edges_toward).
pub fn distance_to_face(edges: &[f64], elevation_of_face: f64, plane: Option<Plane>, x: f64, y: f64, elevation: f64, pixels_per_unit: f64, dx: f64, dy: f64) -> f64 {
	if let Some(plane) = plane {
		return distance_to_sloped_face(edges, plane, x, y, elevation, pixels_per_unit, dx, dy);
	}
	let vertical_gap = (elevation - elevation_of_face).abs() * pixels_per_unit;
	if is_point_inside_edges_toward(edges, x, y, dx, dy, 1.0) {
		return vertical_gap;
	}
	length_2d(distance_to_edges(edges, x, y), vertical_gap)
}

/// Straight to the plane when the foot of that lies within the outline, else to the nearest outline edge lifted onto the plane.
fn distance_to_sloped_face(edges: &[f64], plane: Plane, x: f64, y: f64, elevation: f64, pixels_per_unit: f64, dx: f64, dy: f64) -> f64 {
	// the plane as Z - k (a + b x + c y) = 0, its gradient (-k b, -k c, 1)
	let gradient_x = -pixels_per_unit * plane.b;
	let gradient_y = -pixels_per_unit * plane.c;
	let height_above_plane = (elevation - plane.height(x, y)) * pixels_per_unit;
	let gradient_squared = gradient_x * gradient_x + gradient_y * gradient_y + 1.0;
	let foot_x = x - (height_above_plane / gradient_squared) * gradient_x;
	let foot_y = y - (height_above_plane / gradient_squared) * gradient_y;
	if is_point_inside_edges_toward(edges, foot_x, foot_y, dx, dy, 1.0) {
		return height_above_plane.abs() / gradient_squared.sqrt();
	}
	let z = elevation * pixels_per_unit;
	let mut nearest = f64::INFINITY;
	for edge in edges.as_chunks::<EDGE_STRIDE>().0.iter() {
		let (start_x, start_y) = (edge[0], edge[1]);
		let start_z = plane.height(start_x, start_y) * pixels_per_unit;
		let delta_x = edge[EDGE_END_X] - start_x;
		let delta_y = edge[EDGE_END_Y] - start_y;
		let delta_z = plane.height(edge[EDGE_END_X], edge[EDGE_END_Y]) * pixels_per_unit - start_z;
		let length_squared = delta_x * delta_x + delta_y * delta_y + delta_z * delta_z;
		let along = if length_squared != 0.0 { (((x - start_x) * delta_x + (y - start_y) * delta_y + (z - start_z) * delta_z) / length_squared).clamp(0.0, 1.0) } else { 0.0 };
		let distance = length_3d(start_x + delta_x * along - x, start_y + delta_y * along - y, start_z + delta_z * along - z);
		nearest = nearest.min(distance);
	}
	nearest
}

/// One edge of a region's side (its EDGE_STRIDE f64s), standing from bottom to top, or up to its roof at the point of the edge
/// nearest in plan.
pub fn distance_to_side(edge: &[f64], bottom: f64, top: f64, roof: Option<&Roof>, x: f64, y: f64, elevation: f64, pixels_per_unit: f64) -> f64 {
	let mut top = top;
	if let Some(roof) = roof {
		let delta_x = edge[EDGE_END_X] - edge[0];
		let delta_y = edge[EDGE_END_Y] - edge[1];
		let length_squared = delta_x * delta_x + delta_y * delta_y;
		let along = if length_squared != 0.0 { (((x - edge[0]) * delta_x + (y - edge[1]) * delta_y) / length_squared).clamp(0.0, 1.0) } else { 0.0 };
		top = roof_height(roof, edge[0] + delta_x * along, edge[1] + delta_y * along);
	}
	let vertical_gap = (bottom - elevation).max(elevation - top).max(0.0) * pixels_per_unit;
	length_2d(distance_to_edges(edge, x, y), vertical_gap)
}
