//! Core's elevated surface exposure (ElevatedSurfaceExposureGenerator, client/canvas/geometry/shapes/
//! elevated-surface-exposure-polygon.mjs), with i_overlay in place of Clipper: the part of each surface above a source that is
//! seen over its edge from below, as far in as a sight line over the edge stays within `threshold` of the surface. Core keeps
//! the result for fog of war exploration.
//!
//! Input (scripts/perception/exposure.js writes it): origin x, y, elevation; threshold; the source polygon's outline (point
//! count, coordinates); the boundary shapes (paths); then the surfaces: a count, and for each its elevation, its region's
//! paths (outlines and holes, as the region's polygon tree has them), and the paths of the occluded surfaces subtracted from it.

use crate::geometry::{Box2, Path, bounding_box, bounding_box_of_points, intersection, overlay_shapes, signed_area, union};
use crate::reader::Reader;
use i_overlay::core::overlay_rule::OverlayRule;

// Core cuts the surface edges with the source polygon widened by half a pixel (Clipper's offset, mitred), so edges nearly along
// its outline are kept. Here each edge keeps what is inside the outline or this near it (a round widening, which differs only
// past sharp outer corners), worked out per segment: an offset and a clip through the overlay engine cost far more, for these
// few segments, in fixed set-up than in work.
const SOURCE_OUTLINE_TOLERANCE_PIXELS: f64 = 0.5;

// A band reaching past the surface is cut short just beyond it (see add_band_piece), this far past the circle around the
// origin that holds the surface, so its far edge stays outside the surface.
const FAR_EDGE_REACH_PAST_SURFACE: f64 = 1.5;
const FAR_EDGE_MARGIN_PIXELS: f64 = 1.0;

struct Point {
	x: f64,
	y: f64,
}

struct Surface {
	elevation: f64,
	paths: Vec<Path>,
	occluders: Vec<Path>,
}

pub fn surface_exposure(data: &[f64]) -> Vec<Vec<Path>> {
	let mut reader = Reader::new(data);
	let origin = Point { x: reader.next(), y: reader.next() };
	let origin_elevation = reader.next();
	let threshold = reader.next();
	let outline_point_count = reader.count();
	let outline = reader.take(outline_point_count * 2).to_vec();
	let boundary_shapes = reader.paths();
	let surfaces: Vec<Surface> = (0..reader.count())
		.map(|_| Surface {
			elevation: reader.next(),
			paths: reader.paths(),
			occluders: reader.paths(),
		})
		.collect();
	if outline.len() < 6 || !(threshold > 0.0) {
		return Vec::new();
	}
	let outline: Vec<[f64; 2]> = outline.as_chunks::<2>().0.to_vec();
	let outline_bounds = bounding_box_of_points(&outline).padded(SOURCE_OUTLINE_TOLERANCE_PIXELS);
	let mut visible_by_surface: Vec<(Vec<Vec<Path>>, Box2)> = Vec::new();
	for surface in &surfaces {
		let factor = 1.0 + threshold / (surface.elevation - origin_elevation).max(0.0);
		let visible = visible_area(&origin, factor, surface, &outline, outline_bounds);
		if !visible.is_empty() {
			let bounds = bounding_box(visible.iter().flatten(), 0.0);
			visible_by_surface.push((visible, bounds));
		}
	}
	// each surface's area is already one clean set of shapes: only overlapping ones need uniting
	let is_any_overlap = visible_by_surface.iter().enumerate().any(|(index, (_, bounds))| visible_by_surface[index + 1..].iter().any(|(_, other)| bounds.overlaps(other)));
	if boundary_shapes.is_empty() && !is_any_overlap {
		return visible_by_surface.into_iter().flat_map(|(shapes, _)| shapes).collect();
	}
	let visible_areas: Vec<Path> = visible_by_surface.into_iter().flat_map(|(shapes, _)| shapes.into_iter().flatten()).collect();
	match boundary_shapes.split_last() {
		None => overlay_shapes(&visible_areas, &[], OverlayRule::Subject),
		Some((last, first)) => {
			let mut constrained = union(&visible_areas);
			for boundary_shape in first {
				constrained = intersection(&constrained, std::slice::from_ref(boundary_shape));
			}
			overlay_shapes(&constrained, std::slice::from_ref(last), OverlayRule::Intersect)
		}
	}
}

fn is_inside(outline: &[[f64; 2]], x: f64, y: f64) -> bool {
	let mut inside = false;
	for index in 0..outline.len() {
		let [x0, y0] = outline[index];
		let [x1, y1] = outline[(index + 1) % outline.len()];
		if (y0 > y) != (y1 > y) && x < x0 + (y - y0) * (x1 - x0) / (y1 - y0) {
			inside = !inside;
		}
	}
	inside
}

/// Where a segment crosses the outline, as parameters along it strictly between its ends.
fn outline_crossings(outline: &[[f64; 2]], start: [f64; 2], end: [f64; 2]) -> Vec<f64> {
	let (dx, dy) = (end[0] - start[0], end[1] - start[1]);
	let mut crossings = Vec::new();
	for index in 0..outline.len() {
		let [x0, y0] = outline[index];
		let [x1, y1] = outline[(index + 1) % outline.len()];
		let (ex, ey) = (x1 - x0, y1 - y0);
		let denominator = dx * ey - dy * ex;
		if denominator == 0.0 {
			continue;
		}
		let (ox, oy) = (x0 - start[0], y0 - start[1]);
		let t = (ox * ey - oy * ex) / denominator;
		let u = (ox * dy - oy * dx) / denominator;
		if t > 0.0 && t < 1.0 && (0.0..=1.0).contains(&u) {
			crossings.push(t);
		}
	}
	crossings.sort_by(f64::total_cmp);
	crossings
}

type Interval = (f64, f64);

/// The parameters t where `value + slope * t` lies in [low, high], within `interval`.
fn linear_within(interval: Interval, value: f64, slope: f64, low: f64, high: f64) -> Option<Interval> {
	let (mut from, mut to) = interval;
	if slope == 0.0 {
		return (value >= low && value <= high).then_some(interval);
	}
	let (first, second) = ((low - value) / slope, (high - value) / slope);
	from = from.max(first.min(second));
	to = to.min(first.max(second));
	(from <= to).then_some((from, to))
}

/// Where the segment from `start` along `delta` is within `radius` of `center`.
fn within_disk(start: [f64; 2], delta: [f64; 2], center: [f64; 2], radius: f64) -> Option<Interval> {
	let (ox, oy) = (start[0] - center[0], start[1] - center[1]);
	let a = delta[0] * delta[0] + delta[1] * delta[1];
	let b = 2.0 * (delta[0] * ox + delta[1] * oy);
	let c = ox * ox + oy * oy - radius * radius;
	let discriminant = b * b - 4.0 * a * c;
	if discriminant < 0.0 {
		return None;
	}
	let root = discriminant.sqrt();
	Some(((-b - root) / (2.0 * a), (-b + root) / (2.0 * a)))
}

/// Where a segment is within `radius` of an outline edge: a capsule, convex, so one interval (the hull of the segment's spans
/// in the disks at the edge's ends and in the strip along it).
fn within_capsule(start: [f64; 2], delta: [f64; 2], edge_start: [f64; 2], edge_end: [f64; 2], radius: f64) -> Option<Interval> {
	let (ex, ey) = (edge_end[0] - edge_start[0], edge_end[1] - edge_start[1]);
	let edge_length = ex.hypot(ey);
	let mut spans = vec![within_disk(start, delta, edge_start, radius), within_disk(start, delta, edge_end, radius)];
	if edge_length > 0.0 {
		let (ox, oy) = (start[0] - edge_start[0], start[1] - edge_start[1]);
		let along = linear_within((f64::NEG_INFINITY, f64::INFINITY), (ox * ex + oy * ey) / edge_length, (delta[0] * ex + delta[1] * ey) / edge_length, 0.0, edge_length);
		spans.push(along.and_then(|along| linear_within(along, (ex * oy - ey * ox) / edge_length, (ex * delta[1] - ey * delta[0]) / edge_length, -radius, radius)));
	}
	let spans: Vec<Interval> = spans.into_iter().flatten().collect();
	let from = spans.iter().map(|span| span.0).fold(f64::INFINITY, f64::min).max(0.0);
	let to = spans.iter().map(|span| span.1).fold(f64::NEG_INFINITY, f64::max).min(1.0);
	(from < to).then_some((from, to))
}

/// The pieces of a segment the source sees: those inside the outline or within SOURCE_OUTLINE_TOLERANCE_PIXELS of it.
fn add_seen_pieces(pieces: &mut Vec<([f64; 2], [f64; 2])>, outline: &[[f64; 2]], start: [f64; 2], end: [f64; 2]) {
	let delta = [end[0] - start[0], end[1] - start[1]];
	let at = |t: f64| [start[0] + delta[0] * t, start[1] + delta[1] * t];
	let mut seen: Vec<Interval> = Vec::new();
	let mut cuts = vec![0.0];
	cuts.extend(outline_crossings(outline, start, end));
	cuts.push(1.0);
	for pair in cuts.windows(2) {
		let [x, y] = at((pair[0] + pair[1]) / 2.0);
		if is_inside(outline, x, y) {
			seen.push((pair[0], pair[1]));
		}
	}
	let segment_bounds = bounding_box_of_points(&[start, end]).padded(SOURCE_OUTLINE_TOLERANCE_PIXELS);
	for index in 0..outline.len() {
		let (edge_start, edge_end) = (outline[index], outline[(index + 1) % outline.len()]);
		if bounding_box_of_points(&[edge_start, edge_end]).overlaps(&segment_bounds) {
			seen.extend(within_capsule(start, delta, edge_start, edge_end, SOURCE_OUTLINE_TOLERANCE_PIXELS));
		}
	}
	seen.sort_by(|first, second| first.0.total_cmp(&second.0));
	let mut merged: Option<Interval> = None;
	for (from, to) in seen {
		match merged {
			Some((merged_from, merged_to)) if from <= merged_to => merged = Some((merged_from, merged_to.max(to))),
			_ => {
				if let Some((merged_from, merged_to)) = merged {
					pieces.push((at(merged_from), at(merged_to)));
				}
				merged = Some((from, to));
			}
		}
	}
	if let Some((merged_from, merged_to)) = merged {
		pieces.push((at(merged_from), at(merged_to)));
	}
}

// core's orient2dFast(p0, p1, origin) > 0
fn is_facing(x0: f64, y0: f64, x1: f64, y1: f64, origin: &Point) -> bool {
	(y0 - origin.y) * (x1 - origin.x) - (x0 - origin.x) * (y1 - origin.y) > 0.0
}

/// The runs of a surface's edges that face the origin, as open polylines; a path facing it all the way round is closed by
/// repeating its first point. Paths outside the widened source outline's bounds are left out, as core does.
fn facing_edges(paths: &[Path], origin: &Point, outline_bounds: Box2) -> Vec<Vec<[f64; 2]>> {
	let mut runs = Vec::new();
	for path in paths {
		let points = path.as_chunks::<2>().0;
		let point_count = points.len();
		if point_count < 2 || !bounding_box([path], 0.0).overlaps(&outline_bounds) {
			continue;
		}
		let facing: Vec<bool> = (0..point_count)
			.map(|index| {
				let [x0, y0] = points[index];
				let [x1, y1] = points[(index + 1) % point_count];
				is_facing(x0, y0, x1, y1, origin)
			})
			.collect();
		let Some(first_not_facing) = facing.iter().position(|is| !is) else {
			let mut closed: Vec<[f64; 2]> = points.to_vec();
			closed.push(points[0]);
			runs.push(closed);
			continue;
		};
		let mut run: Vec<[f64; 2]> = Vec::new();
		for step in 1..=point_count {
			let edge = (first_not_facing + step) % point_count;
			if facing[edge] {
				if run.is_empty() {
					run.push(points[edge]);
				}
				run.push(points[(edge + 1) % point_count]);
			} else if !run.is_empty() {
				runs.push(std::mem::take(&mut run));
			}
		}
		if !run.is_empty() {
			runs.push(run);
		}
	}
	runs
}

fn visible_area(origin: &Point, factor: f64, surface: &Surface, outline: &[[f64; 2]], outline_bounds: Box2) -> Vec<Vec<Path>> {
	let facing = facing_edges(&surface.paths, origin, outline_bounds);
	let mut seen_pieces = Vec::new();
	for run in &facing {
		for pair in run.windows(2) {
			if bounding_box_of_points(pair).overlaps(&outline_bounds) {
				add_seen_pieces(&mut seen_pieces, outline, pair[0], pair[1]);
			}
		}
	}
	if seen_pieces.is_empty() {
		return Vec::new();
	}
	let Box2 { min_x, min_y, max_x, max_y } = bounding_box(&surface.paths, 0.0);
	let farthest_corner = [(min_x, min_y), (max_x, min_y), (max_x, max_y), (min_x, max_y)].iter().map(|(x, y)| (x - origin.x).hypot(y - origin.y)).fold(0.0, f64::max);
	let far_reach = farthest_corner * FAR_EDGE_REACH_PAST_SURFACE + FAR_EDGE_MARGIN_PIXELS;
	let mut bands: Vec<Path> = Vec::new();
	for (start, end) in seen_pieces {
		add_band_pieces(&mut bands, origin, factor, far_reach, start, end);
	}
	if bands.is_empty() {
		return Vec::new();
	}
	if surface.occluders.is_empty() {
		return overlay_shapes(&bands, &surface.paths, OverlayRule::Intersect);
	}
	let visible = intersection(&bands, &surface.paths);
	if visible.is_empty() { Vec::new() } else { overlay_shapes(&visible, &surface.occluders, OverlayRule::Difference) }
}

/// Core sweeps each visible edge away from the origin by `factor` (a band over the surface). Here each edge segment is a band of
/// its own, split where the origin's perpendicular meets it so no piece spans a right angle seen from the origin. A piece
/// reaching past the surface is cut short at `far_reach` from the origin: with under a right angle between its sides, its far
/// edge then stays beyond the circle holding the surface, so the surface sees the same band (core instead caps the factor at
/// what Clipper's integer range allows, far past any scene).
fn add_band_pieces(bands: &mut Vec<Path>, origin: &Point, factor: f64, far_reach: f64, start: [f64; 2], end: [f64; 2]) {
	let (dx, dy) = (end[0] - start[0], end[1] - start[1]);
	let length_squared = dx * dx + dy * dy;
	if length_squared == 0.0 {
		return;
	}
	let foot = ((origin.x - start[0]) * dx + (origin.y - start[1]) * dy) / length_squared;
	if foot > 0.0 && foot < 1.0 {
		let middle = [start[0] + dx * foot, start[1] + dy * foot];
		add_band_piece(bands, origin, factor, far_reach, start, middle);
		add_band_piece(bands, origin, factor, far_reach, middle, end);
	} else {
		add_band_piece(bands, origin, factor, far_reach, start, end);
	}
}

fn add_band_piece(bands: &mut Vec<Path>, origin: &Point, factor: f64, far_reach: f64, start: [f64; 2], end: [f64; 2]) {
	let nearer = (start[0] - origin.x).hypot(start[1] - origin.y).min((end[0] - origin.x).hypot(end[1] - origin.y));
	if nearer == 0.0 {
		return;
	}
	let piece_factor = factor.min(far_reach / nearer).max(1.0);
	let swept = |point: [f64; 2]| [origin.x + (point[0] - origin.x) * piece_factor, origin.y + (point[1] - origin.y) * piece_factor];
	let [far_end_x, far_end_y] = swept(end);
	let [far_start_x, far_start_y] = swept(start);
	let mut band = vec![start[0], start[1], end[0], end[1], far_end_x, far_end_y, far_start_x, far_start_y];
	// all one way round, so overlapping pieces add up under the non-zero rule (core makes each band positive likewise)
	if signed_area(&band) < 0.0 {
		band = band.chunks(2).rev().flat_map(|point| point.to_vec()).collect();
	}
	if signed_area(&band) != 0.0 {
		bands.push(band);
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn encode(origin: (f64, f64, f64), threshold: f64, outline: &[f64], boundaries: &[Path], surfaces: &[(f64, Vec<Path>, Vec<Path>)]) -> Vec<f64> {
		let paths = |data: &mut Vec<f64>, paths: &[Path]| {
			data.push(paths.len() as f64);
			for path in paths {
				data.push((path.len() / 2) as f64);
				data.extend_from_slice(path);
			}
		};
		let mut data = vec![origin.0, origin.1, origin.2, threshold, (outline.len() / 2) as f64];
		data.extend_from_slice(outline);
		paths(&mut data, boundaries);
		data.push(surfaces.len() as f64);
		for (elevation, surface_paths, occluders) in surfaces {
			data.push(*elevation);
			paths(&mut data, surface_paths);
			paths(&mut data, occluders);
		}
		data
	}

	fn rectangle(x0: f64, y0: f64, x1: f64, y1: f64) -> Path {
		vec![x0, y0, x1, y0, x1, y1, x0, y1]
	}

	fn area(shapes: &[Vec<Path>]) -> f64 {
		shapes.iter().flat_map(|shape| shape.iter()).map(|path| signed_area(path)).sum::<f64>().abs()
	}

	#[test]
	fn an_edge_just_outside_the_outline_counts_as_seen() {
		// the outline ends 0.3 pixels short of the balcony's near edge
		let outline = rectangle(-1000.0, -1000.0, 99.7, 1000.0);
		let balcony = rectangle(100.0, -50.0, 300.0, 50.0);
		let shapes = surface_exposure(&encode((0.0, 0.0, 0.0), 5.0, &outline, &[], &[(10.0, vec![balcony], vec![])]));
		assert!((area(&shapes) - 5000.0).abs() < 1.0);
	}

	// The near edge (x 100) seen from y -50 to 0.5 (half a pixel past the outline): the band, from x 100 to 150, runs from the
	// balcony's side (y -50) to the ray through (100, 0.5), y = x / 200: 2500 + (150² - 100²) / 400.
	const SEEN_TO_HALF_A_PIXEL_PAST_Y_0: f64 = 2531.25;

	#[test]
	fn only_the_seen_part_of_an_edge_makes_a_band() {
		// the outline covers the near edge's lower half (y below 0)
		let outline = rectangle(-1000.0, -1000.0, 1000.0, 0.0);
		let balcony = rectangle(100.0, -50.0, 300.0, 50.0);
		let shapes = surface_exposure(&encode((0.0, 0.0, 0.0), 5.0, &outline, &[], &[(10.0, vec![balcony], vec![])]));
		assert!((area(&shapes) - SEEN_TO_HALF_A_PIXEL_PAST_Y_0).abs() < 0.5, "exposed {}", area(&shapes));
	}

	#[test]
	fn an_edge_along_the_outline_counts_only_as_far_as_the_outline_goes() {
		// the outline runs along the balcony's near edge (x 100) from y -50 to 0, then turns away from it
		let outline = vec![-1000.0, -1000.0, 100.0, -1000.0, 100.0, 0.0, -1000.0, 0.0];
		let balcony = rectangle(100.0, -50.0, 300.0, 50.0);
		let shapes = surface_exposure(&encode((0.0, 0.0, 0.0), 5.0, &outline, &[], &[(10.0, vec![balcony], vec![])]));
		assert!((area(&shapes) - SEEN_TO_HALF_A_PIXEL_PAST_Y_0).abs() < 0.5, "exposed {}", area(&shapes));
	}

	#[test]
	fn separate_surfaces_stay_separate_and_overlapping_ones_unite() {
		let outline = rectangle(-1000.0, -1000.0, 1000.0, 1000.0);
		let source = (0.0, 0.0, 30.0);
		let apart = surface_exposure(&encode(source, 5.0, &outline, &[], &[(10.0, vec![rectangle(100.0, -50.0, 200.0, 50.0)], vec![]), (20.0, vec![rectangle(-200.0, -50.0, -100.0, 50.0)], vec![])]));
		assert_eq!(apart.len(), 2);
		let overlapping = surface_exposure(&encode(source, 5.0, &outline, &[], &[(10.0, vec![rectangle(100.0, -50.0, 200.0, 50.0)], vec![]), (20.0, vec![rectangle(150.0, -50.0, 250.0, 50.0)], vec![])]));
		assert_eq!(overlapping.len(), 1);
		assert!((area(&overlapping) - 150.0 * 100.0).abs() < 1.0);
	}

	// Source at the origin, 10 below a surface from x 100 to 300 (a balcony), threshold 5: from below, the sight line over the
	// near edge (x 100) is 5 above the surface at x 150, so the strip from 100 to 150 is exposed.
	#[test]
	fn the_strip_past_the_near_edge_is_exposed() {
		let outline = rectangle(-1000.0, -1000.0, 1000.0, 1000.0);
		let balcony = rectangle(100.0, -50.0, 300.0, 50.0);
		let shapes = surface_exposure(&encode((0.0, 0.0, 0.0), 5.0, &outline, &[], &[(10.0, vec![balcony], vec![])]));
		assert_eq!(shapes.len(), 1);
		// the strip widens away from the origin: x from 100 to 150, y within the rays through (100, ±50), clipped to ±50
		let exposed = area(&shapes);
		let expected = 0.5 * (100.0 + 100.0) * 50.0;
		assert!((exposed - expected).abs() < 1.0, "exposed {exposed}, expected {expected}");
	}

	#[test]
	fn a_source_above_the_surface_or_a_hidden_edge_exposes_nothing_past_it() {
		let outline = rectangle(-1000.0, -1000.0, 1000.0, 1000.0);
		let balcony = rectangle(100.0, -50.0, 300.0, 50.0);
		// the outline stops short of the balcony: its edge is not seen
		let short_outline = rectangle(-1000.0, -1000.0, 50.0, 1000.0);
		assert!(surface_exposure(&encode((0.0, 0.0, 0.0), 5.0, &short_outline, &[], &[(10.0, vec![balcony.clone()], vec![])])).is_empty());
		// at or above the surface the band reaches all the way across it
		let shapes = surface_exposure(&encode((0.0, 0.0, 20.0), 5.0, &outline, &[], &[(10.0, vec![balcony], vec![])]));
		assert!((area(&shapes) - 200.0 * 100.0).abs() < 1.0);
	}

	#[test]
	fn occluders_and_boundary_shapes_cut_it() {
		let outline = rectangle(-1000.0, -1000.0, 1000.0, 1000.0);
		let balcony = rectangle(100.0, -50.0, 300.0, 50.0);
		let source = (0.0, 0.0, 20.0);
		let occluded = surface_exposure(&encode(source, 5.0, &outline, &[], &[(10.0, vec![balcony.clone()], vec![rectangle(200.0, -100.0, 400.0, 100.0)])]));
		assert!((area(&occluded) - 100.0 * 100.0).abs() < 1.0);
		let bounded = surface_exposure(&encode(source, 5.0, &outline, &[rectangle(-1000.0, 0.0, 1000.0, 1000.0), rectangle(-1000.0, -1000.0, 150.0, 1000.0)], &[(10.0, vec![balcony], vec![])]));
		assert!((area(&bounded) - 50.0 * 50.0).abs() < 1.0);
	}
}
