//! Meshing a source's shape (its pieces: outlines with their holes) as core's PolygonMesher meshes a plain outline: the
//! shape is offset inwards in passes of at most `MAX_PIXELS_PER_PASS`, each vertex carrying a depth from `depth_outer` on the
//! outline to `depth_inner` inside (the soft edge). Every pass offsets the whole shape, so holes get a soft edge too, and each
//! band between two passes, and the inside, is triangulated with even-odd filling (the passes nest, an inner pass's outlines
//! inside the outer's and its holes around the outer's), so no boolean operation is needed between passes.

use crate::geometry::{Path, signed_area};
use i_overlay::core::fill_rule::FillRule;
use i_overlay::mesh::float::outline::offset::OutlineOffset;
use i_overlay::mesh::float::style::{LineJoin, OutlineStyle};
use i_triangle::float::triangulator::Triangulator;
use i_triangle::int::validation::Validation;
use std::collections::HashMap;

const MAX_PIXELS_PER_PASS: f64 = 3.0;
/// Core's ClipperOffset miter limit of 7 (a miter at most 7 times the offset), as the smallest corner angle that keeps a miter:
/// 2 asin(1 / 7).
const MITER_MIN_ANGLE: f64 = 0.286_725_3;
/// Vertices that come back from the triangulation within this many pixels of a pass's vertex take its depth.
const VERTEX_MATCH_PIXELS: f64 = 1e-3;

pub struct MeshOptions {
	/// Pixels; negative insets, as core's EDGE_OFFSET. Zero makes no soft edge.
	pub offset: f64,
	pub depth_outer: f64,
	pub depth_inner: f64,
	/// When normalizing, vertices are given relative to (x, y) in units of `radius`, as core's mesher does with `normalize`.
	pub normalize: bool,
	pub x: f64,
	pub y: f64,
	pub radius: f64,
}

#[derive(Default)]
pub struct Mesh {
	pub vertices: Vec<f64>,
	pub depths: Vec<f64>,
	pub indices: Vec<u32>,
}

type Contour = Vec<[f64; 2]>;

fn contour_of(path: &Path, winding: f64) -> Contour {
	let mut points: Contour = path.as_chunks::<2>().0.iter().map(|point| [point[0], point[1]]).collect();
	if (signed_area(path) * winding) < 0.0 {
		points.reverse();
	}
	points
}

fn vertex_key(point: [f64; 2]) -> (i64, i64) {
	((point[0] / VERTEX_MATCH_PIXELS).round() as i64, (point[1] / VERTEX_MATCH_PIXELS).round() as i64)
}

/// `pieces`: each an outline, then its holes. None when nothing is left to mesh.
pub fn mesh_shape(pieces: &[Vec<Path>], options: &MeshOptions) -> Option<Mesh> {
	// outlines counterclockwise and holes clockwise, as i_overlay gives and reads them
	let shapes: Vec<Vec<Contour>> = pieces
		.iter()
		.filter(|piece| piece.first().is_some_and(|outline| outline.len() >= 6 && piece.iter().all(|path| crate::geometry::is_finite_path(path))))
		.map(|piece| piece.iter().enumerate().filter(|(_, path)| path.len() >= 6).map(|(index, path)| contour_of(path, if index == 0 { 1.0 } else { -1.0 })).collect())
		.collect();
	if shapes.is_empty() {
		return None;
	}
	let pass_count = (options.offset.abs() / MAX_PIXELS_PER_PASS).ceil() as usize;
	let pass_depth = |pass: usize| {
		if pass_count == 0 { 1.0 } else { options.depth_outer + (options.depth_inner - options.depth_outer) * (pass as f64 / pass_count as f64) }
	};
	let mut passes: Vec<Vec<Vec<Contour>>> = vec![shapes];
	// Each pass is inset from the shape itself, by its share of the offset: insetting the previous pass instead (as core's mesher
	// does) compounds the points each inset adds where it bevels a gentle turn.
	for pass in 1..=pass_count {
		let style = OutlineStyle::new(-options.offset.abs() * pass as f64 / pass_count as f64).line_join(LineJoin::Miter(MITER_MIN_ANGLE));
		let inset = crate::profile::timed("  mesh offset", || passes[0].outline(&style));
		if inset.is_empty() {
			break;
		}
		passes.push(inset);
	}
	let depth_by_vertex: Vec<HashMap<(i64, i64), f64>> =
		passes.iter().enumerate().map(|(pass, shapes)| shapes.iter().flatten().flatten().map(|point| (vertex_key(*point), pass_depth(pass))).collect()).collect();

	let mut mesh = Mesh::default();
	let mut triangulator = Triangulator::<u32, i32>::new(256, Validation::with_fill_rule(FillRule::EvenOdd), Default::default());
	triangulator.delaunay(false);
	for pass in 0..passes.len() {
		// the band down to the next pass, or the inside for the last
		let mut contours: Vec<Contour> = passes[pass].iter().flatten().cloned().collect();
		if let Some(inner) = passes.get(pass + 1) {
			contours.extend(inner.iter().flatten().cloned());
		}
		let triangulation = crate::profile::timed("  mesh triangulation", || triangulator.triangulate(&contours));
		let first = (mesh.depths.len()) as u32;
		for point in &triangulation.points {
			let key = vertex_key(*point);
			let depth = depth_by_vertex[pass].get(&key).or_else(|| depth_by_vertex.get(pass + 1).and_then(|depths| depths.get(&key))).copied().unwrap_or_else(|| pass_depth(pass));
			let point: [f64; 2] = *point;
			if options.normalize {
				mesh.vertices.push((point[0] - options.x) / options.radius);
				mesh.vertices.push((point[1] - options.y) / options.radius);
			} else {
				mesh.vertices.extend_from_slice(&point);
			}
			mesh.depths.push(depth);
		}
		mesh.indices.extend(triangulation.indices.iter().map(|index| first + index));
	}
	if mesh.indices.is_empty() { None } else { Some(mesh) }
}

#[cfg(test)]
mod tests {
	use super::*;

	fn square(x: f64, y: f64, size: f64) -> Path {
		vec![x, y, x + size, y, x + size, y + size, x, y + size]
	}

	fn area(mesh: &Mesh) -> f64 {
		mesh.indices
			.chunks(3)
			.map(|triangle| {
				let [a, b, c] = [triangle[0], triangle[1], triangle[2]].map(|index| [mesh.vertices[2 * index as usize], mesh.vertices[2 * index as usize + 1]]);
				((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])).abs() / 2.0
			})
			.sum()
	}

	const OPTIONS: MeshOptions = MeshOptions { offset: -8.0, depth_outer: 0.0, depth_inner: 1.0, normalize: false, x: 0.0, y: 0.0, radius: 1.0 };

	#[test]
	fn covers_the_shape_with_its_hole() {
		let pieces = vec![vec![square(0.0, 0.0, 100.0), square(40.0, 40.0, 20.0)]];
		let mesh = mesh_shape(&pieces, &OPTIONS).unwrap();
		assert!((area(&mesh) - (10_000.0 - 400.0)).abs() < 1.0, "area {}", area(&mesh));
	}

	#[test]
	fn depth_runs_from_the_outline_inwards() {
		let pieces = vec![vec![square(0.0, 0.0, 100.0)]];
		let mesh = mesh_shape(&pieces, &OPTIONS).unwrap();
		for (index, depth) in mesh.depths.iter().enumerate() {
			let (x, y) = (mesh.vertices[2 * index], mesh.vertices[2 * index + 1]);
			let inset = x.min(y).min(100.0 - x).min(100.0 - y);
			assert!((depth - (inset / 8.0).min(1.0)).abs() < 0.01, "depth {depth} at inset {inset}");
		}
	}

	#[test]
	fn hole_gets_a_soft_edge_too() {
		let pieces = vec![vec![square(0.0, 0.0, 100.0), square(40.0, 40.0, 20.0)]];
		let mesh = mesh_shape(&pieces, &OPTIONS).unwrap();
		let mut on_hole = mesh.depths.iter().enumerate().filter(|(index, _)| {
			let (x, y) = (mesh.vertices[2 * index], mesh.vertices[2 * index + 1]);
			(40.0..=60.0).contains(&x) && (40.0..=60.0).contains(&y)
		});
		assert!(on_hole.clone().count() >= 4);
		assert!(on_hole.all(|(_, depth)| *depth == 0.0));
	}

	#[test]
	fn islands_and_no_soft_edge() {
		let pieces = vec![vec![square(0.0, 0.0, 10.0)], vec![square(50.0, 0.0, 10.0)]];
		let mesh = mesh_shape(&pieces, &MeshOptions { offset: 0.0, ..OPTIONS }).unwrap();
		assert!((area(&mesh) - 200.0).abs() < 0.01);
		assert!(mesh.depths.iter().all(|depth| *depth == 1.0));
	}
}
