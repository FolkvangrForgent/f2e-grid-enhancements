//! Boolean operations on paths through i_overlay, non-zero unless said.

use super::{Box2, Path, bounding_box, clip_to_half_plane, is_finite_path, path_from_box, with_winding};
use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::float::scale::FixedScaleFloatOverlay;
use i_overlay::float::single::SingleFloatOverlay;

fn contours(paths: &[Path]) -> Vec<Vec<[f64; 2]>> {
	paths.iter().filter(|path| is_finite_path(path)).map(|path| path.as_chunks::<2>().0.iter().map(|point| [point[0], point[1]]).collect()).collect()
}

fn flatten(shapes: Vec<Vec<Vec<[f64; 2]>>>) -> Vec<Path> {
	let mut paths = Vec::new();
	for shape in shapes {
		for contour in shape {
			if contour.len() >= 3 {
				paths.push(contour.iter().flat_map(|point| [point[0], point[1]]).collect());
			}
		}
	}
	paths
}

fn overlay(subject: &[Path], clip: &[Path], rule: OverlayRule, fill: FillRule) -> Vec<Path> {
	let subject = contours(subject);
	let clip = contours(clip);
	if subject.is_empty() && clip.is_empty() {
		return Vec::new();
	}
	crate::profile::timed("  i_overlay boolean op", || flatten(subject.overlay(&clip, rule, fill)))
}

/// The union of some paths with every point snapped to a grid of 1 / `scale` pixels, so edges that nearly coincide (neighbouring
/// floors' lit parts, worked out apart) become one and leave no hairline between them.
pub fn union_snapped(paths: &[Path], scale: f64) -> Vec<Path> {
	let subject = contours(paths);
	if subject.is_empty() {
		return Vec::new();
	}
	let empty: Vec<Vec<[f64; 2]>> = Vec::new();
	match crate::profile::timed("  i_overlay boolean op (snapped)", || subject.overlay_with_fixed_scale(&empty, OverlayRule::Subject, FillRule::NonZero, scale)) {
		Ok(shapes) => flatten(shapes),
		Err(_) => union(paths),
	}
}

pub fn union(paths: &[Path]) -> Vec<Path> {
	overlay(paths, &[], OverlayRule::Subject, FillRule::NonZero)
}

/// The union of several areas, each read on its own (its holes cut only its own outlines). Concatenating them under one fill
/// rule instead would let a hole in one area cancel an overlapping outline of another, leaving that spot uncovered.
pub fn union_of_areas<'a>(areas: impl IntoIterator<Item = &'a [Path]>) -> Vec<Path> {
	let mut united: Vec<Path> = Vec::new();
	for area in areas {
		united = if united.is_empty() { area.to_vec() } else { overlay(&united, area, OverlayRule::Union, FillRule::NonZero) };
	}
	united
}

/// A boolean operation kept as shapes: each an outline followed by its holes (an outline inside a hole is a shape of its own).
pub fn overlay_shapes(subject: &[Path], clip: &[Path], rule: OverlayRule) -> Vec<Vec<Path>> {
	let subject = contours(subject);
	let clip = contours(clip);
	if subject.is_empty() && clip.is_empty() {
		return Vec::new();
	}
	let shapes = crate::profile::timed("  i_overlay boolean op", || subject.overlay(&clip, rule, FillRule::NonZero));
	shapes
		.into_iter()
		.map(|shape| shape.into_iter().filter(|contour| contour.len() >= 3).map(|contour| contour.iter().flat_map(|point| [point[0], point[1]]).collect()).collect::<Vec<Path>>())
		.filter(|shape| !shape.is_empty())
		.collect()
}

pub fn intersection_shapes(subject: &[Path], clip: &[Path]) -> Vec<Vec<Path>> {
	if subject.is_empty() || clip.is_empty() {
		return Vec::new();
	}
	overlay_shapes(subject, clip, OverlayRule::Intersect)
}

pub fn intersection(subject: &[Path], clip: &[Path]) -> Vec<Path> {
	if subject.is_empty() || clip.is_empty() {
		return Vec::new();
	}
	overlay(subject, clip, OverlayRule::Intersect, FillRule::NonZero)
}

pub fn difference(subject: &[Path], clip: &[Path]) -> Vec<Path> {
	if clip.is_empty() {
		return subject.to_vec();
	}
	overlay(subject, clip, OverlayRule::Difference, FillRule::NonZero)
}

/// The part of `paths` where alpha x + beta y + gamma >= 0, or the whole when alpha and beta are 0.
pub fn on_side_of(paths: &[Path], alpha: f64, beta: f64, gamma: f64) -> Vec<Path> {
	if alpha == 0.0 && beta == 0.0 {
		return if gamma >= 0.0 { paths.to_vec() } else { Vec::new() };
	}
	let bounds = bounding_box(paths.iter(), 1.0);
	let corners = path_from_box(&bounds);
	let sides: Vec<f64> = corners.as_chunks::<2>().0.iter().map(|point| alpha * point[0] + beta * point[1] + gamma).collect();
	if sides.iter().all(|&side| side >= 0.0) {
		return paths.to_vec();
	}
	if sides.iter().all(|&side| side < 0.0) {
		return Vec::new();
	}
	match clip_to_half_plane(&corners, -alpha, -beta, -gamma) {
		Some(side) => intersection(paths, &[side]),
		None => Vec::new(),
	}
}

/// Where at least two of some areas overlap, within `bounds`.
pub fn covered_twice(areas: &[Vec<Path>], bounds: &Box2) -> Vec<Path> {
	let grown_box = Box2 { min_x: bounds.min_x - 1.0, min_y: bounds.min_y - 1.0, max_x: bounds.max_x + 1.0, max_y: bounds.max_y + 1.0 };
	let mut all: Vec<Path> = areas.iter().flatten().cloned().collect();
	all.push(with_winding(&path_from_box(&grown_box), -1.0));
	overlay(&all, &[], OverlayRule::Subject, FillRule::Positive)
}

#[cfg(test)]
mod tests {
	use super::*;

	fn square(min: f64, max: f64) -> Path {
		vec![min, min, max, min, max, max, min, max]
	}

	fn reversed(path: Path) -> Path {
		path.chunks(2).rev().flat_map(|point| point.to_vec()).collect()
	}

	#[test]
	fn intersection_shapes_keeps_holes_with_their_outline_and_islands_apart() {
		// a lit area with a hole, and an island lit inside the hole
		let lit = vec![square(0.0, 100.0), reversed(square(30.0, 70.0)), square(45.0, 55.0)];
		let shapes = intersection_shapes(&[square(-10.0, 110.0)], &lit);
		assert_eq!(shapes.len(), 2);
		let mut path_counts: Vec<usize> = shapes.iter().map(Vec::len).collect();
		path_counts.sort();
		assert_eq!(path_counts, vec![1, 2], "the island alone; the outline with its hole");
	}

	#[test]
	fn intersection_shapes_of_disjoint_paths_is_empty() {
		assert!(intersection_shapes(&[square(0.0, 10.0)], &[square(20.0, 30.0)]).is_empty());
		assert!(intersection_shapes(&[], &[square(20.0, 30.0)]).is_empty());
	}
}
