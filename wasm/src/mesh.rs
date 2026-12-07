//! Meshes a shape with holes as core's PolygonMesher meshes an outline: inset in passes of at most `MAX_PIXELS_PER_PASS`, depth
//! running from `depth_outer` to `depth_inner`, each band triangulated even-odd (the passes nest, so no boolean is needed).
//! Vertices carry their floor's drop below the source, bands cut along floors so it is exact per triangle; a grid spaces light
//! is cut along its spaces instead, each vertex carrying its space's distance (−1 for none). With a soft edge, a space next to
//! one at another distance blends to theirs across a band of the soft edge's width along its sides, so the step between them
//! is soft too.

use crate::geometry::{Box2, Path, bounding_box, clip_to_box, difference, intersection_shapes, signed_area, union};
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
	/// When normalizing, drops are given in units of this: the light's own radius, its sphere's (core caps the polygon's
	/// radius, which `radius` is, at the scene's size).
	pub drop_radius: f64,
	/// A light's bright radius over its dim one (core's ratio, where its shaders turn from bright to dim), for its grid spaces'
	/// bands: a side between a bright space and a dim one is held at it, so the turn lies along the side. NaN for none.
	pub bright_ratio: f64,
	/// Half the width of the shaders' turn from bright to dim around the ratio, in distance: the band takes it across its outer
	/// half, so the turn is as soft as the band is wide, then goes on to the space's own distance.
	pub bright_turn: f64,
}

/// A floor's lit part and its drop below the source there, in pixels: drop[0] + drop[1] x + drop[2] y.
pub struct FloorDrop {
	pub drop: [f64; 3],
	pub paths: Vec<Path>,
}

impl FloorDrop {
	fn at(&self, point: [f64; 2]) -> f64 {
		self.drop[0] + self.drop[1] * point[0] + self.drop[2] * point[1]
	}
}

/// A grid space of a light drawn by spaces: its outline and its distance from the light by the grid's measure, in the light's
/// own radius (as drops are, `drop_radius`).
pub struct Cell {
	pub distance: f64,
	pub path: Path,
}

#[derive(Default)]
pub struct Mesh {
	pub vertices: Vec<f64>,
	pub depths: Vec<f64>,
	pub drops: Vec<f64>,
	/// the distance the shaders take as is (a grid space's); −1 for them to measure it
	pub cell_distances: Vec<f64>,
	pub indices: Vec<u32>,
}

/// What decides a triangle's drops and offsets: a floor (or, when None, the floor each vertex is in), or a grid space (its
/// inside, or the band along its sides blending to its neighbours').
#[derive(Clone, Copy)]
enum Part<'a> {
	Floor(Option<&'a FloorDrop>),
	Cell(&'a Cell),
	CellBand(usize),
}

/// A space's inside, then the rings of its band from its sides inwards.
type CellBands = (Vec<Path>, Vec<Vec<Path>>);

/// Corners of neighbouring spaces within this many pixels are the same corner (hex corners differ in their last bits).
const CELL_TOUCH_PIXELS: f64 = 0.05;

/// A convex space's outline moved in by `width` on every side; None when it closes up.
fn inset_convex(path: &Path, width: f64) -> Option<Path> {
	let contour = contour_of(path, 1.0);
	let count = contour.len();
	let centroid = contour.iter().fold([0.0, 0.0], |sum, point| [sum[0] + point[0] / count as f64, sum[1] + point[1] / count as f64]);
	// each side's line moved inwards (toward the centroid, as the space is convex): a point on it and its direction
	let lines: Vec<([f64; 2], [f64; 2])> = (0..count)
		.map(|index| {
			let (a, b) = (contour[index], contour[(index + 1) % count]);
			let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
			let length = dx.hypot(dy);
			let (mut nx, mut ny) = (-dy / length, dx / length);
			if nx * (centroid[0] - a[0]) + ny * (centroid[1] - a[1]) < 0.0 {
				(nx, ny) = (-nx, -ny);
			}
			([a[0] + nx * width, a[1] + ny * width], [dx, dy])
		})
		.collect();
	let mut inset = Vec::with_capacity(2 * count);
	for index in 0..count {
		let (p, d) = lines[(index + count - 1) % count];
		let (q, e) = lines[index];
		let cross = d[0] * e[1] - d[1] * e[0];
		if cross.abs() < 1e-12 {
			inset.extend_from_slice(&q);
			continue;
		}
		let t = ((q[0] - p[0]) * e[1] - (q[1] - p[1]) * e[0]) / cross;
		inset.extend_from_slice(&[p[0] + d[0] * t, p[1] + d[1] * t]);
	}
	// closed up when it turned inside out
	(signed_area(&inset) * signed_area(path) > 0.0 && signed_area(&inset).abs() < signed_area(path).abs() && signed_area(&inset).abs() > width * width).then_some(inset)
}

type Contour = Vec<[f64; 2]>;

fn contour_of(path: &Path, winding: f64) -> Contour {
	let mut points: Contour = path.as_chunks::<2>().0.iter().map(|point| [point[0], point[1]]).collect();
	if (signed_area(path) * winding) < 0.0 {
		points.reverse();
	}
	points
}

fn path_of(contour: &Contour, reversed: bool) -> Path {
	let mut path: Path = contour.iter().flat_map(|point| [point[0], point[1]]).collect();
	if reversed {
		let mut flipped = Vec::with_capacity(path.len());
		for point in path.as_chunks::<2>().0.iter().rev() {
			flipped.extend_from_slice(point);
		}
		path = flipped;
	}
	path
}

fn vertex_key(point: [f64; 2]) -> (i64, i64) {
	((point[0] / VERTEX_MATCH_PIXELS).round() as i64, (point[1] / VERTEX_MATCH_PIXELS).round() as i64)
}

fn distance_to_contours(point: [f64; 2], contours: &[Contour]) -> f64 {
	let mut nearest = f64::INFINITY;
	for contour in contours {
		for index in 0..contour.len() {
			let (a, b) = (contour[index], contour[(index + 1) % contour.len()]);
			let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
			let length = dx * dx + dy * dy;
			let t = if length > 0.0 { (((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length).clamp(0.0, 1.0) } else { 0.0 };
			nearest = nearest.min((point[0] - a[0] - t * dx).hypot(point[1] - a[1] - t * dy));
		}
	}
	nearest
}

fn is_inside(point: [f64; 2], paths: &[Path]) -> bool {
	let mut inside = false;
	for path in paths {
		let points = path.as_chunks::<2>().0;
		for index in 0..points.len() {
			let (a, b) = (points[index], points[(index + 1) % points.len()]);
			if (a[1] > point[1]) != (b[1] > point[1]) && point[0] < a[0] + (point[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0]) {
				inside = !inside;
			}
		}
	}
	inside
}

fn boxes_meet(first: &Box2, second: &Box2) -> bool {
	first.min_x <= second.max_x && first.max_x >= second.min_x && first.min_y <= second.max_y && first.max_y >= second.min_y
}

/// `pieces`: each an outline, then its holes. `floors`: the lit floors' drops (none: every drop is zero). `cells`: the grid
/// spaces of a light drawn by them, or none. None when nothing is left to mesh.
pub fn mesh_shape(pieces: &[Vec<Path>], options: &MeshOptions, floors: &[FloorDrop], cells: &[Cell]) -> Option<Mesh> {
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
		if pass_count == 0 { 1.0 } else { options.depth_outer + (options.depth_inner - options.depth_outer) * (pass.min(pass_count) as f64 / pass_count as f64) }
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
	let outline: Vec<Contour> = passes[0].iter().flatten().cloned().collect();
	// a vertex a cut along the floors made: its depth by how far in from the outline it lies, within its band's
	let depth_of = |point: [f64; 2], pass: usize| {
		let key = vertex_key(point);
		if let Some(depth) = depth_by_vertex[pass].get(&key).or_else(|| depth_by_vertex.get(pass + 1).and_then(|depths| depths.get(&key))) {
			return *depth;
		}
		if pass + 1 >= passes.len() || options.offset == 0.0 {
			return pass_depth(pass);
		}
		let share = (distance_to_contours(point, &outline) / options.offset.abs()).min(1.0);
		let depth = options.depth_outer + (options.depth_inner - options.depth_outer) * share;
		let (first, second) = (pass_depth(pass), pass_depth(pass + 1));
		depth.clamp(first.min(second), first.max(second))
	};

	// the floors made not to overlap (each was grown a hair), so no triangle is drawn twice; one plane needs no cutting
	let by_cells = !cells.is_empty();
	// a space on the bright side of the ratio (at it included, as a point at the bright radius is bright) or the dim one,
	// moved clear of the shaders' turn there, so the whole space is drawn as its side: at the ratio, the turn's middle, it would
	// be half bright
	let ratio = options.bright_ratio;
	let clear = |distance: f64| {
		if !ratio.is_finite() {
			distance
		} else if distance <= ratio + 1e-9 {
			distance.min(ratio - options.bright_turn)
		} else {
			distance.max(ratio + options.bright_turn)
		}
	};
	let moved: Vec<Cell> = cells.iter().map(|cell| Cell { distance: clear(cell.distance), path: cell.path.clone() }).collect();
	let cells = moved.as_slice();
	let split = !by_cells && floors.len() > 1;
	let mut disjoint: Vec<(usize, Vec<Path>, Box2)> = Vec::new();
	let mut all_floors: Vec<Path> = Vec::new();
	if split {
		for (index, floor) in floors.iter().enumerate() {
			let own = if all_floors.is_empty() { floor.paths.clone() } else { difference(&floor.paths, &all_floors) };
			all_floors = union(&[all_floors, floor.paths.clone()].concat());
			if !own.is_empty() {
				let bounds = bounding_box(own.iter(), 0.0);
				disjoint.push((index, own, bounds));
			}
		}
	}
	let floor_at = |point: [f64; 2]| floors.iter().find(|floor| is_inside(point, &floor.paths)).or(floors.first());
	let cell_bounds: Vec<Box2> = cells.iter().map(|cell| bounding_box(std::iter::once(&cell.path), 0.0)).collect();
	let all_cells = if by_cells { union(&cells.iter().map(|cell| cell.path.clone()).collect::<Vec<_>>()) } else { Vec::new() };
	let cell_at = |point: [f64; 2]| cells.iter().find(|cell| is_inside(point, std::slice::from_ref(&cell.path))).or(cells.first());
	let cell_contours: Vec<Contour> = cells.iter().map(|cell| contour_of(&cell.path, 1.0)).collect();
	let touches = |index: usize, point: [f64; 2]| {
		boxes_meet(&cell_bounds[index].padded(CELL_TOUCH_PIXELS), &Box2 { min_x: point[0], min_y: point[1], max_x: point[0], max_y: point[1] })
			&& distance_to_contours(point, std::slice::from_ref(&cell_contours[index])) <= CELL_TOUCH_PIXELS
	};
	// each space's inside and band, for those touching a space at another distance (a band elsewhere would not blend)
	let band_width = options.offset.abs();
	let cell_bands: Vec<Option<CellBands>> = cells
		.iter()
		.enumerate()
		.map(|(index, cell)| {
			if band_width == 0.0 {
				return None;
			}
			let differs = cells.iter().enumerate().any(|(other, neighbour)| {
				other != index
					&& neighbour.distance != cell.distance
					&& boxes_meet(&cell_bounds[index].padded(CELL_TOUCH_PIXELS), &cell_bounds[other])
					&& cell_contours[index].iter().any(|corner| touches(other, *corner))
			});
			if !differs {
				return None;
			}
			// the band in two rings, so the turn's half (its outer ring) and the rest each ramp evenly
			let inside = inset_convex(&cell.path, band_width).map_or_else(Vec::new, |inset| vec![inset]);
			let middle = inset_convex(&cell.path, band_width / 2.0).map_or_else(Vec::new, |inset| vec![inset]);
			let mut rings = vec![if middle.is_empty() { vec![cell.path.clone()] } else { difference(std::slice::from_ref(&cell.path), &middle) }];
			if !middle.is_empty() {
				rings.push(if inside.is_empty() { middle.clone() } else { difference(&middle, &inside) });
			}
			Some((inside, rings))
		})
		.collect();
	// a band vertex: from the average of the spaces at the nearest point of its space's side, to its space's own distance
	let band_distance = |index: usize, point: [f64; 2]| {
		let contour = &cell_contours[index];
		let mut nearest = (f64::INFINITY, point);
		for side in 0..contour.len() {
			let (a, b) = (contour[side], contour[(side + 1) % contour.len()]);
			let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
			let length = dx * dx + dy * dy;
			let t = if length > 0.0 { (((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length).clamp(0.0, 1.0) } else { 0.0 };
			let on_side = [a[0] + t * dx, a[1] + t * dy];
			let distance = (point[0] - on_side[0]).hypot(point[1] - on_side[1]);
			if distance < nearest.0 {
				nearest = (distance, on_side);
			}
		}
		let meeting: Vec<f64> = (0..cells.len()).filter(|other| *other == index || touches(*other, nearest.1)).map(|other| cells[other].distance).collect();
		let (least, most) = meeting.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(least, most), distance| (least.min(*distance), most.max(*distance)));
		let own = cells[index].distance;
		let share = (nearest.0 / band_width).min(1.0);
		if least < ratio && most > ratio {
			// across the turn over the outer half, then on to its own (clear of the turn)
			let turned = ratio + (own - ratio).signum() * options.bright_turn;
			return if share <= 0.5 { ratio + (turned - ratio) * share * 2.0 } else { turned + (own - turned) * (share - 0.5) * 2.0 };
		}
		let at_side = meeting.iter().sum::<f64>() / meeting.len() as f64;
		at_side + (own - at_side) * share
	};

	let mut mesh = Mesh::default();
	let mut triangulator = Triangulator::<u32, i32>::new(256, Validation::with_fill_rule(FillRule::EvenOdd), Default::default());
	triangulator.delaunay(false);
	let mut add = |contours: &[Contour], pass: usize, part: Part, mesh: &mut Mesh| {
		let triangulation = crate::profile::timed("  mesh triangulation", || triangulator.triangulate(contours));
		let first = mesh.depths.len() as u32;
		for point in &triangulation.points {
			let point: [f64; 2] = *point;
			let (plan_x, plan_y) = if options.normalize { ((point[0] - options.x) / options.radius, (point[1] - options.y) / options.radius) } else { (point[0], point[1]) };
			let (drop, cell_distance) = match part {
				Part::Cell(cell) => (0.0, cell.distance),
				Part::CellBand(index) => (0.0, band_distance(index, point)),
				Part::Floor(_) if by_cells => (0.0, cell_at(point).map_or(-1.0, |cell| cell.distance)),
				Part::Floor(floor) => {
					let drop = floor.or_else(|| if split { floor_at(point) } else { floors.first() }).map_or(0.0, |floor| floor.at(point).max(0.0));
					(if options.normalize { drop / options.drop_radius } else { drop }, -1.0)
				}
			};
			mesh.vertices.push(plan_x);
			mesh.vertices.push(plan_y);
			mesh.drops.push(drop);
			mesh.cell_distances.push(cell_distance);
			mesh.depths.push(depth_of(point, pass));
		}
		mesh.indices.extend(triangulation.indices.iter().map(|index| first + index));
	};
	for pass in 0..passes.len() {
		// the band down to the next pass, or the inside for the last
		let mut contours: Vec<Contour> = passes[pass].iter().flatten().cloned().collect();
		if let Some(inner) = passes.get(pass + 1) {
			contours.extend(inner.iter().flatten().cloned());
		}
		if !split && !by_cells {
			add(&contours, pass, Part::Floor(None), &mut mesh);
			continue;
		}
		// as non-zero paths: the inner pass reversed cancels the outer's inside
		let mut region: Vec<Path> = passes[pass].iter().flatten().map(|contour| path_of(contour, false)).collect();
		if let Some(inner) = passes.get(pass + 1) {
			region.extend(inner.iter().flatten().map(|contour| path_of(contour, true)));
		}
		let region_box = bounding_box(region.iter(), 0.0);
		if by_cells {
			for (index, (cell, bounds)) in cells.iter().zip(&cell_bounds).enumerate() {
				if !boxes_meet(&region_box, bounds) {
					continue;
				}
				// cut to the space's box first (cheap), so the boolean operation sees little more than the space
				let near: Vec<Path> = region.iter().filter_map(|path| clip_to_box(path, bounds)).collect();
				if near.is_empty() {
					continue;
				}
				let parts: Vec<(&[Path], Part)> = match &cell_bands[index] {
					Some((inside, rings)) => std::iter::once((inside.as_slice(), Part::Cell(cell))).chain(rings.iter().map(|ring| (ring.as_slice(), Part::CellBand(index)))).collect(),
					None => vec![(std::slice::from_ref(&cell.path), Part::Cell(cell))],
				};
				for (area, part) in parts {
					if area.is_empty() {
						continue;
					}
					let in_cell: Vec<Contour> = intersection_shapes(&near, area).iter().flatten().map(|path| contour_of(path, 1.0)).collect();
					if !in_cell.is_empty() {
						add(&in_cell, pass, part, &mut mesh);
					}
				}
			}
			let rest: Vec<Contour> = difference(&region, &all_cells).iter().map(|path| contour_of(path, 1.0)).collect();
			if !rest.is_empty() {
				add(&rest, pass, Part::Floor(None), &mut mesh);
			}
			continue;
		}
		for (index, own, bounds) in &disjoint {
			if !boxes_meet(&region_box, bounds) {
				continue;
			}
			let on_floor: Vec<Contour> = intersection_shapes(&region, own).iter().flatten().map(|path| contour_of(path, 1.0)).collect();
			if !on_floor.is_empty() {
				add(&on_floor, pass, Part::Floor(Some(&floors[*index])), &mut mesh);
			}
		}
		// what no floor covers (hairlines the floors' union snapped away): each vertex by the floor it is in
		let rest: Vec<Contour> = difference(&region, &all_floors).iter().map(|path| contour_of(path, 1.0)).collect();
		if !rest.is_empty() {
			add(&rest, pass, Part::Floor(None), &mut mesh);
		}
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

	const OPTIONS: MeshOptions =
		MeshOptions { offset: -8.0, depth_outer: 0.0, depth_inner: 1.0, normalize: false, x: 0.0, y: 0.0, radius: 1.0, drop_radius: 1.0, bright_ratio: f64::NAN, bright_turn: 0.0 };

	#[test]
	fn blends_spaces_at_other_distances_across_a_band() {
		let pieces = vec![vec![[0.0, 0.0, 200.0, 0.0, 200.0, 100.0, 0.0, 100.0].to_vec()]];
		let cells = [Cell { distance: 0.25, path: square(0.0, 0.0, 100.0) }, Cell { distance: 0.75, path: square(100.0, 0.0, 100.0) }];
		let mesh = mesh_shape(&pieces, &OPTIONS, &[], &cells).unwrap();
		assert!((area(&mesh) - 20_000.0).abs() < 1.0, "area {}", area(&mesh));
		for index in 0..mesh.depths.len() {
			let (x, y) = (mesh.vertices[2 * index], mesh.vertices[2 * index + 1]);
			let distance = mesh.cell_distances[index];
			let expected = if (x - 100.0).abs() < 1e-6 && y > 1e-6 && y < 100.0 - 1e-6 {
				Some(0.5)
			} else if x < 92.0 - 1e-6 {
				Some(0.25)
			} else if x > 108.0 + 1e-6 {
				Some(0.75)
			} else {
				None
			};
			if let Some(expected) = expected {
				assert!((distance - expected).abs() < 1e-9, "({x}, {y}): {distance}, expected {expected}");
			}
			assert!((0.25 - 1e-9..=0.75 + 1e-9).contains(&distance), "({x}, {y}): {distance}");
		}
		// the shared side, at both spaces' bands, at the average
		assert!((0..mesh.depths.len()).any(|index| (mesh.vertices[2 * index] - 100.0).abs() < 1e-6 && (mesh.cell_distances[index] - 0.5).abs() < 1e-9));
		// a bright space next to a dim one: the side at the bright ratio, so the shaders turn there
		let mesh = mesh_shape(&pieces, &MeshOptions { bright_ratio: 0.6, bright_turn: 0.01, ..OPTIONS }, &[], &cells).unwrap();
		for index in 0..mesh.depths.len() {
			let (x, y) = (mesh.vertices[2 * index], mesh.vertices[2 * index + 1]);
			// nearer the shared side than the outer ones
			if y < 4.0 + 1e-6 || y > 96.0 - 1e-6 {
				continue;
			}
			let expected = if (x - 100.0).abs() < 1e-6 {
				Some(0.6)
			} else if (x - 104.0).abs() < 1e-6 {
				Some(0.61)
			} else if (x - 96.0).abs() < 1e-6 {
				Some(0.59)
			} else {
				None
			};
			if let Some(expected) = expected {
				assert!((mesh.cell_distances[index] - expected).abs() < 1e-9, "({x}): {}, expected {expected}", mesh.cell_distances[index]);
			}
		}
		assert!((0..mesh.depths.len()).any(|index| (mesh.vertices[2 * index] - 104.0).abs() < 1e-6));
	}

	#[test]
	fn a_space_at_the_bright_ratio_is_bright() {
		let pieces = vec![vec![[0.0, 0.0, 200.0, 0.0, 200.0, 100.0, 0.0, 100.0].to_vec()]];
		let cells = [Cell { distance: 0.5, path: square(0.0, 0.0, 100.0) }, Cell { distance: 0.75, path: square(100.0, 0.0, 100.0) }];
		let mesh = mesh_shape(&pieces, &MeshOptions { bright_ratio: 0.5, bright_turn: 0.01, ..OPTIONS }, &[], &cells).unwrap();
		for index in 0..mesh.depths.len() {
			let (x, distance) = (mesh.vertices[2 * index], mesh.cell_distances[index]);
			if x < 92.0 - 1e-6 {
				assert!((distance - 0.49).abs() < 1e-9, "({x}): {distance}");
			}
			if x > 108.0 + 1e-6 {
				assert!((distance - 0.75).abs() < 1e-9, "({x}): {distance}");
			}
		}
	}

	#[test]
	fn insets_a_convex_space_on_every_side() {
		let inset = inset_convex(&square(0.0, 0.0, 100.0), 8.0).unwrap();
		assert!((signed_area(&inset).abs() - 84.0 * 84.0).abs() < 1e-6, "{inset:?}");
		assert!(inset_convex(&square(0.0, 0.0, 10.0), 8.0).is_none());
	}

	#[test]
	fn covers_the_shape_with_its_hole() {
		let pieces = vec![vec![square(0.0, 0.0, 100.0), square(40.0, 40.0, 20.0)]];
		let mesh = mesh_shape(&pieces, &OPTIONS, &[], &[]).unwrap();
		assert!((area(&mesh) - (10_000.0 - 400.0)).abs() < 1.0, "area {}", area(&mesh));
	}

	#[test]
	fn depth_runs_from_the_outline_inwards() {
		let pieces = vec![vec![square(0.0, 0.0, 100.0)]];
		let mesh = mesh_shape(&pieces, &OPTIONS, &[], &[]).unwrap();
		for (index, depth) in mesh.depths.iter().enumerate() {
			let (x, y) = (mesh.vertices[2 * index], mesh.vertices[2 * index + 1]);
			let inset = x.min(y).min(100.0 - x).min(100.0 - y);
			assert!((depth - (inset / 8.0).min(1.0)).abs() < 0.01, "depth {depth} at inset {inset}");
		}
	}

	#[test]
	fn hole_gets_a_soft_edge_too() {
		let pieces = vec![vec![square(0.0, 0.0, 100.0), square(40.0, 40.0, 20.0)]];
		let mesh = mesh_shape(&pieces, &OPTIONS, &[], &[]).unwrap();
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
		let mesh = mesh_shape(&pieces, &MeshOptions { offset: 0.0, ..OPTIONS }, &[], &[]).unwrap();
		assert!((area(&mesh) - 200.0).abs() < 0.01);
		assert!(mesh.depths.iter().all(|depth| *depth == 1.0));
	}

	#[test]
	fn drops_follow_each_floor() {
		let pieces = vec![vec![square(0.0, 0.0, 100.0)]];
		// the left half 50 pixels below the source, the right half sloping from 50 down to 100
		let floors = [
			FloorDrop { drop: [50.0, 0.0, 0.0], paths: vec![square(0.0, 0.0, 50.0), square(0.0, 50.0, 50.0)] },
			FloorDrop { drop: [0.0, 1.0, 0.0], paths: vec![vec![50.0, 0.0, 100.0, 0.0, 100.0, 100.0, 50.0, 100.0]] },
		];
		let mesh = mesh_shape(&pieces, &OPTIONS, &floors, &[]).unwrap();
		assert!((area(&mesh) - 10_000.0).abs() < 1.0, "area {}", area(&mesh));
		// every triangle on one floor: its drop at its centroid is the floor's there
		for triangle in mesh.indices.chunks(3) {
			let [x, y, drop] = [0, 1, 2].map(|part| triangle.iter().map(|&index| if part == 2 { mesh.drops[index as usize] } else { mesh.vertices[2 * index as usize + part] }).sum::<f64>() / 3.0);
			let expected = if x < 50.0 { 50.0 } else { x };
			assert!((drop - expected).abs() < 1e-6, "drop {drop} at ({x}, {y})");
		}
	}

	#[test]
	fn one_floor_needs_no_cutting() {
		let pieces = vec![vec![square(0.0, 0.0, 100.0)]];
		let floors = [FloorDrop { drop: [10.0, 0.0, 0.5], paths: vec![square(-10.0, -10.0, 120.0)] }];
		let mesh = mesh_shape(&pieces, &OPTIONS, &floors, &[]).unwrap();
		for (index, drop) in mesh.drops.iter().enumerate() {
			assert!((drop - (10.0 + 0.5 * mesh.vertices[2 * index + 1])).abs() < 1e-9);
		}
	}

	#[test]
	fn grid_spaces_draw_at_their_distance() {
		// two spaces side by side, at distances 0.25 and 0.5; with no soft edge, so no band blends them
		let pieces = vec![vec![vec![0.0, 0.0, 200.0, 0.0, 200.0, 100.0, 0.0, 100.0]]];
		let cells = [Cell { distance: 0.25, path: square(0.0, 0.0, 100.0) }, Cell { distance: 0.5, path: square(100.0, 0.0, 100.0) }];
		let mesh = mesh_shape(&pieces, &MeshOptions { offset: 0.0, ..OPTIONS }, &[], &cells).unwrap();
		assert!((area(&mesh) - 20_000.0).abs() < 1.0, "area {}", area(&mesh));
		for triangle in mesh.indices.chunks(3) {
			let x = triangle.iter().map(|&index| mesh.vertices[2 * index as usize]).sum::<f64>() / 3.0;
			let expected = if x < 100.0 { 0.25 } else { 0.5 };
			for &index in triangle {
				let index = index as usize;
				assert_eq!(mesh.cell_distances[index], expected);
			}
		}
	}
}
