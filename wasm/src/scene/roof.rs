//! A region's roof (scripts/geometry/roof.js shapes it, as pieces each with its plane): its height at a point, and where a
//! segment's run over it bends.

use crate::geometry::edges::is_point_inside_edges_toward;
use crate::geometry::{distance_to_segment, length_2d};
use crate::scene::Roof;

// An off-axis direction, so the inside test's ray does not run along a grid-aligned edge.
const UNALIGNED_RAY_Y: f64 = 0.37;

/// On or beyond the outline, the nearest piece.
fn piece_at(roof: &Roof, x: f64, y: f64) -> usize {
	let is_inside = |index: usize| {
		let piece = &roof.pieces[index];
		let [min_x, min_y, max_x, max_y] = piece.bounds;
		x >= min_x && x <= max_x && y >= min_y && y <= max_y && is_point_inside_edges_toward(&piece.edges, x, y, 1.0, UNALIGNED_RAY_Y, 1.0)
	};
	let last = roof.last_piece.get();
	if last < roof.pieces.len() && is_inside(last) {
		return last;
	}
	for index in 0..roof.pieces.len() {
		if index != last && is_inside(index) {
			roof.last_piece.set(index);
			return index;
		}
	}
	let mut nearest = 0;
	let mut nearest_distance = f64::INFINITY;
	for (index, piece) in roof.pieces.iter().enumerate() {
		for path in &piece.paths {
			let count = path.len();
			for at in (0..count).step_by(2) {
				let next = (at + 2) % count;
				let distance = distance_to_segment(x, y, path[at], path[at + 1], path[next], path[next + 1]);
				if distance < nearest_distance {
					nearest = index;
					nearest_distance = distance;
				}
			}
		}
	}
	nearest
}

/// A convex roof is the lowest of its planes, never below its floor (the eave strip's height, where it has one).
pub fn roof_height(roof: &Roof, x: f64, y: f64) -> f64 {
	if !roof.is_lowest {
		return roof.pieces[piece_at(roof, x, y)].plane.height(x, y);
	}
	let height = roof.planes.iter().map(|plane| plane.height(x, y)).fold(f64::INFINITY, f64::min);
	height.max(roof.floor)
}

/// Fractions along the segment where it passes under a ridge, hip or valley line, so one face is the roof between each pair.
pub fn roof_bends(roof: &Roof, ax: f64, ay: f64, bx: f64, by: f64) -> Vec<f64> {
	if roof.is_lowest {
		// Along the segment each plane's height is a line in the fraction (its height at the start, and how much it rises by the
		// end). The roof is the lowest of them: from the one lowest at the start (the one falling fastest on a tie), walk on to the
		// first that runs under it, and so on to the end. Only a falling one can, so each step looks at every plane once.
		let lines: Vec<(f64, f64)> = roof
			.planes
			.iter()
			.map(|plane| {
				let start = plane.height(ax, ay);
				(start, plane.height(bx, by) - start)
			})
			.collect();
		let mut current = lines[0];
		for &line in &lines {
			if line.0 < current.0 || (line.0 == current.0 && line.1 < current.1) {
				current = line;
			}
		}
		let mut bends = vec![0.0];
		// where the plane that is the roof meets the floor (an eave strip's height), between `from` and `to`, the roof bends too
		let meet_floor = |line: (f64, f64), from: f64, to: f64, bends: &mut Vec<f64>| {
			if !(roof.floor > f64::NEG_INFINITY) || line.1 == 0.0 {
				return;
			}
			let crossing = (roof.floor - line.0) / line.1;
			if crossing > from + 1e-12 && crossing < to - 1e-12 {
				bends.push(crossing);
			}
		};
		let mut fraction = 0.0;
		loop {
			let mut next: Option<(f64, f64)> = None;
			let mut next_fraction = 1.0;
			for &line in &lines {
				if !(line.1 < current.1) {
					continue;
				}
				let crossing = (line.0 - current.0) / (current.1 - line.1);
				if crossing <= fraction + 1e-12 || crossing > next_fraction + 1e-12 {
					continue;
				}
				// of those crossing at one point, the one falling fastest takes over
				if next.is_none() || crossing < next_fraction - 1e-12 || line.1 < next.unwrap().1 {
					next = Some(line);
					next_fraction = crossing.min(next_fraction);
				}
			}
			match next {
				Some(line) if next_fraction < 1.0 => {
					meet_floor(current, fraction, next_fraction, &mut bends);
					bends.push(next_fraction);
					current = line;
					fraction = next_fraction;
				}
				_ => {
					meet_floor(current, fraction, 1.0, &mut bends);
					break;
				}
			}
		}
		bends.push(1.0);
		return bends;
	}
	// where it crosses a piece's outline (not running along it)
	let mut fractions = vec![0.0, 1.0];
	let (segment_x, segment_y) = (bx - ax, by - ay);
	for piece in &roof.pieces {
		for path in &piece.paths {
			let count = path.len();
			for at in (0..count).step_by(2) {
				let next = (at + 2) % count;
				let (edge_x, edge_y) = (path[next] - path[at], path[next + 1] - path[at + 1]);
				let denominator = segment_x * edge_y - segment_y * edge_x;
				if denominator.abs() < 1e-12 * length_2d(segment_x, segment_y) * length_2d(edge_x, edge_y) {
					continue;
				}
				let fraction = ((path[at] - ax) * edge_y - (path[at + 1] - ay) * edge_x) / denominator;
				let along_piece = ((path[at] - ax) * segment_y - (path[at + 1] - ay) * segment_x) / denominator;
				if fraction > 1e-9 && fraction < 1.0 - 1e-9 && (0.0..=1.0).contains(&along_piece) {
					fractions.push(fraction);
				}
			}
		}
	}
	fractions.sort_by(f64::total_cmp);
	fractions
}
