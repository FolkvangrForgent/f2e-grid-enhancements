//! Source volumes restricting the source's type occlude its floors where the segment from the source goes into one (a source
//! inside one is not occluded by it). A volume (its reach cut to its star-shaped outline) is split into convex polyhedra, a
//! sector per run of rim and a wedge per cutting edge, whose shadows on a floor plane are convex polygons. Heights in pixels.

use crate::geometry::{Box2, Path, Plane, clip_to_box, difference, signed_area, with_winding};

type Point3 = [f64; 3];
/// Faces, each a convex loop of points.
type Polyhedron = Vec<Vec<Point3>>;

pub struct Occluder {
	pieces: Vec<Polyhedron>,
	plan_bounds: Box2,
}

/// An unbounded volume stands this far above and below (pixels), past anything a floor's shadows reach.
const UNBOUNDED_HEIGHT: f64 = 1e7;
/// How far the sphere drawn as a polyhedron may fall inside the true one (pixels).
const SPHERE_TOLERANCE: f64 = 0.5;
/// A rim point of the outline (an edge's ends and middle) is within this share of the radius from the sphere's rim.
const RIM_TOLERANCE: f64 = 0.01;
/// A piece is cut this share of the source's height short of the source's own height, so nothing projects to infinity.
const NEAR_SOURCE: f64 = 1e-7;

fn dot(a: Point3, b: Point3) -> f64 {
	a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

impl Occluder {
	/// center: x, y (pixels), elevation; radius_z in elevation units, infinite for an unbounded volume; outline: the plan path.
	pub fn new(center: Point3, radius_xy: f64, radius_z: f64, outline: &[f64], pixels_per_unit: f64) -> Option<Occluder> {
		if outline.len() < 6 || !(radius_xy > 0.0) {
			return None;
		}
		let center = [center[0], center[1], center[2] * pixels_per_unit];
		let is_unbounded = !radius_z.is_finite() || !radius_xy.is_finite();
		let points: Vec<[f64; 2]> = {
			let mut points: Vec<[f64; 2]> = outline.as_chunks::<2>().0.iter().map(|point| [point[0], point[1]]).collect();
			if signed_area(outline) < 0.0 {
				points.reverse();
			}
			points
		};
		let mut plan_bounds = Box2 { min_x: f64::INFINITY, min_y: f64::INFINITY, max_x: f64::NEG_INFINITY, max_y: f64::NEG_INFINITY };
		for &[x, y] in &points {
			plan_bounds = Box2 { min_x: plan_bounds.min_x.min(x), min_y: plan_bounds.min_y.min(y), max_x: plan_bounds.max_x.max(x), max_y: plan_bounds.max_y.max(y) };
		}
		let base = if is_unbounded { prism(&plan_bounds, center[2] - UNBOUNDED_HEIGHT, center[2] + UNBOUNDED_HEIGHT) } else { ellipsoid(center, radius_xy, radius_z * pixels_per_unit) };
		let pieces = pieces(base, center, if is_unbounded { f64::INFINITY } else { radius_xy }, &points);
		(!pieces.is_empty()).then_some(Occluder { pieces, plan_bounds })
	}

	/// A volume by grid spaces: a prism per column, its plan path standing half_height (elevation units) above and below the
	/// center, cut to the plan outline (the volume's emission cut by other sources' edges, star-shaped about the center).
	pub fn from_columns(center: Point3, columns: &[(f64, Vec<f64>)], outline: &[f64], pixels_per_unit: f64) -> Option<Occluder> {
		if outline.len() < 6 {
			return None;
		}
		let outline = with_winding(outline, 1.0);
		let mut plan_bounds = Box2 { min_x: f64::INFINITY, min_y: f64::INFINITY, max_x: f64::NEG_INFINITY, max_y: f64::NEG_INFINITY };
		let mut pieces = Vec::new();
		for (half_height, path) in columns {
			if path.len() < 6 || !(*half_height >= 0.0) {
				continue;
			}
			let (bottom, top) = ((center[2] - half_height) * pixels_per_unit, (center[2] + half_height) * pixels_per_unit);
			for points in convex_pieces_within(path, &outline, [center[0], center[1]]) {
				for &[x, y] in &points {
					plan_bounds = Box2 { min_x: plan_bounds.min_x.min(x), min_y: plan_bounds.min_y.min(y), max_x: plan_bounds.max_x.max(x), max_y: plan_bounds.max_y.max(y) };
				}
				pieces.push(polygon_prism(&points, bottom, top));
			}
		}
		(!pieces.is_empty()).then_some(Occluder { pieces, plan_bounds })
	}

	/// The shadows the occluder casts on the plane from the source, each a convex path cut to `within`.
	pub fn shadows_on(&self, source: Point3, plane: Plane, pixels_per_unit: f64, within: &Box2, between: &Box2) -> Vec<Path> {
		if self.plan_bounds.min_x > between.max_x || self.plan_bounds.max_x < between.min_x || self.plan_bounds.min_y > between.max_y || self.plan_bounds.max_y < between.min_y {
			return Vec::new();
		}
		// height above the plane, in pixels
		let height_above = |point: Point3| point[2] - pixels_per_unit * plane.height(point[0], point[1]);
		let source_height = height_above(source);
		if source_height.abs() < 1e-9 {
			return self.shadows_level_with(source, &height_above, within);
		}
		let side = source_height.signum();
		// on the source's side of the plane, and short of the source's own height
		let (normal, offset) = ([side * pixels_per_unit * plane.b, side * pixels_per_unit * plane.c, -side], -side * pixels_per_unit * plane.a);
		let near_offset = source_height.abs() * (1.0 - NEAR_SOURCE) + side * pixels_per_unit * plane.a;
		let mut shadows = Vec::new();
		for piece in &self.pieces {
			let between_them = clip(&clip(piece, normal, offset), [-normal[0], -normal[1], -normal[2]], near_offset);
			let mut projected: Vec<[f64; 2]> = Vec::new();
			for face in &between_them {
				for &point in face {
					let point_height = height_above(point);
					let t = source_height / (source_height - point_height);
					projected.push([source[0] + t * (point[0] - source[0]), source[1] + t * (point[1] - source[1])]);
				}
			}
			let hull = convex_hull(projected);
			if hull.len() < 6 {
				continue;
			}
			if let Some(path) = clip_to_box(&hull, within) {
				shadows.push(with_winding(&path, 1.0));
			}
		}
		shadows
	}
}

impl Occluder {
	/// The shadows on the plane from a source on it (a light standing on its floor): its rays run along the plane, so a piece
	/// hides its cross-section with the plane and everything beyond it from the source, unless the source is inside it.
	fn shadows_level_with(&self, source: Point3, height_above: &dyn Fn(Point3) -> f64, within: &Box2) -> Vec<Path> {
		let mut shadows = Vec::new();
		for piece in &self.pieces {
			let mut section: Vec<[f64; 2]> = Vec::new();
			for face in piece {
				for index in 0..face.len() {
					let (a, b) = (face[index], face[(index + 1) % face.len()]);
					let (height_a, height_b) = (height_above(a), height_above(b));
					if height_a == 0.0 {
						section.push([a[0], a[1]]);
					}
					if (height_a < 0.0 && height_b > 0.0) || (height_a > 0.0 && height_b < 0.0) {
						let t = height_a / (height_a - height_b);
						section.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
					}
				}
			}
			let hull = convex_hull(section);
			if hull.len() < 6 || contains_point(&hull, [source[0], source[1]]) {
				continue;
			}
			let mut reach: Vec<[f64; 2]> = hull.as_chunks::<2>().0.to_vec();
			for &[x, y] in hull.as_chunks::<2>().0 {
				let (dx, dy) = (x - source[0], y - source[1]);
				let length = dx.hypot(dy);
				if length > 0.0 {
					reach.push([x + dx / length * UNBOUNDED_HEIGHT, y + dy / length * UNBOUNDED_HEIGHT]);
				}
			}
			let shadow = convex_hull(reach);
			if shadow.len() < 6 {
				continue;
			}
			if let Some(path) = clip_to_box(&shadow, within) {
				shadows.push(with_winding(&path, 1.0));
			}
		}
		shadows
	}
}

/// Whether a convex path, either way round, holds the point (on its outline counts).
fn contains_point(path: &Path, point: [f64; 2]) -> bool {
	let points = path.as_chunks::<2>().0;
	let mut sign = 0.0;
	for index in 0..points.len() {
		let (a, b) = (points[index], points[(index + 1) % points.len()]);
		let cross = (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
		if cross != 0.0 {
			if sign != 0.0 && cross.signum() != sign {
				return false;
			}
			sign = cross.signum();
		}
	}
	true
}

/// The convex pieces of the reach cut to the outline (counter-clockwise points), star-shaped about the centre.
fn pieces(base: Polyhedron, center: Point3, radius: f64, points: &[[f64; 2]]) -> Vec<Polyhedron> {
	let count = points.len();
	let rim = radius * (1.0 - RIM_TOLERANCE.max(1.0 / radius));
	let distance = |[x, y]: [f64; 2]| (x - center[0]).hypot(y - center[1]);
	// an edge along the rim: both ends and its middle near it (a chord across the sphere has its middle well inside)
	let is_on_rim = |index: usize| {
		let (a, b) = (points[index], points[(index + 1) % count]);
		radius.is_finite() && distance(a) >= rim && distance(b) >= rim && distance([(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0]) >= rim
	};
	let edge_is_rim: Vec<bool> = (0..count).map(is_on_rim).collect();
	if edge_is_rim.iter().all(|&is_rim| is_rim) {
		return vec![base];
	}
	let mut pieces = Vec::new();
	// each edge cutting into the reach: the wedge between it and the centre
	for index in (0..count).filter(|&index| !edge_is_rim[index]) {
		let (a, b) = (points[index], points[(index + 1) % count]);
		let [ax, ay] = [a[0] - center[0], a[1] - center[1]];
		let [bx, by] = [b[0] - center[0], b[1] - center[1]];
		if !(ax * by - ay * bx > 1e-9) {
			continue;
		}
		let mut piece = keep_left_of(&base, [center[0], center[1]], [ax, ay]);
		piece = keep_left_of(&piece, a, [b[0] - a[0], b[1] - a[1]]);
		piece = keep_left_of(&piece, b, [-bx, -by]);
		if !piece.is_empty() {
			pieces.push(piece);
		}
	}
	// each run of rim edges: the sector of the reach from its first point round to its last, in parts of at most half a turn
	// walked from just after a cutting edge, so no run wraps past the start
	let first_cut = (0..count).find(|&index| !edge_is_rim[index]).unwrap_or(0);
	let mut index = (first_cut + 1) % count;
	let mut walked = 0;
	while walked < count {
		if !edge_is_rim[index] {
			index = (index + 1) % count;
			walked += 1;
			continue;
		}
		let start = index;
		while edge_is_rim[index] && walked < count {
			index = (index + 1) % count;
			walked += 1;
		}
		let (from, to) = (points[start], points[index]);
		let start_angle = (from[1] - center[1]).atan2(from[0] - center[0]);
		let mut span = (to[1] - center[1]).atan2(to[0] - center[0]) - start_angle;
		while span <= 0.0 {
			span += std::f64::consts::TAU;
		}
		let parts = (span / std::f64::consts::PI).ceil().max(1.0) as usize;
		for part in 0..parts {
			let (angle_from, angle_to) = (start_angle + span * part as f64 / parts as f64, start_angle + span * (part + 1) as f64 / parts as f64);
			let mut piece = keep_left_of(&base, [center[0], center[1]], [angle_from.cos(), angle_from.sin()]);
			piece = keep_left_of(&piece, [center[0], center[1]], [-angle_to.cos(), -angle_to.sin()]);
			if !piece.is_empty() {
				pieces.push(piece);
			}
		}
	}
	pieces
}

/// The part of a polyhedron on the left of the vertical plane through `origin` along `direction` (plan).
fn keep_left_of(polyhedron: &Polyhedron, origin: [f64; 2], direction: [f64; 2]) -> Polyhedron {
	let normal = [direction[1], -direction[0], 0.0];
	clip(polyhedron, normal, direction[1] * origin[0] - direction[0] * origin[1])
}

/// The part of a convex polyhedron where normal · point <= offset, closed by a cap face along the plane.
fn clip(polyhedron: &Polyhedron, normal: Point3, offset: f64) -> Polyhedron {
	let mut kept = Vec::with_capacity(polyhedron.len() + 1);
	let mut cap: Vec<Point3> = Vec::new();
	for face in polyhedron {
		let mut part = Vec::with_capacity(face.len() + 2);
		let count = face.len();
		for index in 0..count {
			let (point, next) = (face[index], face[(index + 1) % count]);
			let (side, next_side) = (dot(normal, point) - offset, dot(normal, next) - offset);
			if side <= 0.0 {
				part.push(point);
				if side == 0.0 {
					cap.push(point);
				}
			}
			if (side < 0.0 && next_side > 0.0) || (side > 0.0 && next_side < 0.0) {
				let t = side / (side - next_side);
				let crossing = [point[0] + t * (next[0] - point[0]), point[1] + t * (next[1] - point[1]), point[2] + t * (next[2] - point[2])];
				part.push(crossing);
				cap.push(crossing);
			}
		}
		if part.len() >= 3 {
			kept.push(part);
		}
	}
	if cap.len() >= 3 {
		kept.push(ordered_about_centre(cap, normal));
	}
	kept
}

/// Points of one plane ordered round their centre (a convex loop), near duplicates dropped.
fn ordered_about_centre(points: Vec<Point3>, normal: Point3) -> Vec<Point3> {
	let count = points.len() as f64;
	let centre = points.iter().fold([0.0; 3], |sum, point| [sum[0] + point[0] / count, sum[1] + point[1] / count, sum[2] + point[2] / count]);
	// two directions across the plane
	let helper = if normal[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
	let across = |a: Point3, b: Point3| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
	let u = across(normal, helper);
	let v = across(normal, u);
	let mut angled: Vec<(f64, Point3)> = points
		.into_iter()
		.map(|point| {
			let offset = [point[0] - centre[0], point[1] - centre[1], point[2] - centre[2]];
			(dot(offset, v).atan2(dot(offset, u)), point)
		})
		.collect();
	angled.sort_by(|first, second| first.0.total_cmp(&second.0));
	let mut ordered: Vec<Point3> = Vec::with_capacity(angled.len());
	for (_, point) in angled {
		if ordered.last().is_none_or(|last: &Point3| (last[0] - point[0]).abs() + (last[1] - point[1]).abs() + (last[2] - point[2]).abs() > 1e-9) {
			ordered.push(point);
		}
	}
	ordered
}

/// A sphere (an ellipsoid with radius_z on the vertical) as an inscribed polyhedron of latitude bands, within SPHERE_TOLERANCE.
fn ellipsoid(center: Point3, radius_xy: f64, radius_z: f64) -> Polyhedron {
	let largest = radius_xy.max(radius_z);
	let step = (1.0 - (SPHERE_TOLERANCE / largest).min(1.0)).acos();
	let around = ((std::f64::consts::TAU / step).ceil() as usize).clamp(12, 96);
	let bands = (around / 2).max(6);
	let point = |band: usize, index: usize| {
		let polar = std::f64::consts::PI * band as f64 / bands as f64;
		let azimuth = std::f64::consts::TAU * index as f64 / around as f64;
		[center[0] + radius_xy * polar.sin() * azimuth.cos(), center[1] + radius_xy * polar.sin() * azimuth.sin(), center[2] + radius_z * polar.cos()]
	};
	let mut faces = Vec::with_capacity(around * bands);
	for band in 0..bands {
		for index in 0..around {
			let next = (index + 1) % around;
			let face = if band == 0 {
				vec![point(0, 0), point(1, index), point(1, next)]
			} else if band == bands - 1 {
				vec![point(band, index), point(bands, 0), point(band, next)]
			} else {
				vec![point(band, index), point(band + 1, index), point(band + 1, next), point(band, next)]
			};
			faces.push(face);
		}
	}
	faces
}

/// A box over the plan bounds between two heights.
fn prism(bounds: &Box2, bottom: f64, top: f64) -> Polyhedron {
	let corners = [[bounds.min_x, bounds.min_y], [bounds.max_x, bounds.min_y], [bounds.max_x, bounds.max_y], [bounds.min_x, bounds.max_y]];
	let at = |[x, y]: [f64; 2], z: f64| [x, y, z];
	let mut faces: Polyhedron = vec![corners.iter().map(|&corner| at(corner, bottom)).collect(), corners.iter().rev().map(|&corner| at(corner, top)).collect()];
	for index in 0..4 {
		let (a, b) = (corners[index], corners[(index + 1) % 4]);
		faces.push(vec![at(a, bottom), at(b, bottom), at(b, top), at(a, top)]);
	}
	faces
}

/// A convex path's parts within an outline star-shaped about `center` (wound positive), each convex and counter-clockwise: the
/// whole path when the outline holds it, else its part in each triangle of the outline's fan about the center.
fn convex_pieces_within(path: &[f64], outline: &Path, center: [f64; 2]) -> Vec<Vec<[f64; 2]>> {
	let counter_clockwise = |points: &[f64]| {
		let mut points: Vec<[f64; 2]> = points.as_chunks::<2>().0.to_vec();
		if signed_area(points.as_flattened()) < 0.0 {
			points.reverse();
		}
		points
	};
	let path = with_winding(path, 1.0);
	let area = signed_area(&path);
	let outside: f64 = difference(std::slice::from_ref(&path), std::slice::from_ref(outline)).iter().map(|piece| signed_area(piece).abs()).sum();
	if outside <= area * 1e-9 {
		return vec![counter_clockwise(&path)];
	}
	if outside >= area * (1.0 - 1e-9) {
		return Vec::new();
	}
	let points = counter_clockwise(&path);
	let bounds = bounds_of(&points);
	let rim = outline.as_chunks::<2>().0;
	let mut pieces = Vec::new();
	for index in 0..rim.len() {
		let triangle = [center, rim[index], rim[(index + 1) % rim.len()]];
		let turn = (triangle[1][0] - center[0]) * (triangle[2][1] - center[1]) - (triangle[1][1] - center[1]) * (triangle[2][0] - center[0]);
		if turn.abs() < 1e-9 {
			continue;
		}
		let triangle_bounds = bounds_of(&triangle);
		if triangle_bounds.min_x > bounds.max_x || triangle_bounds.max_x < bounds.min_x || triangle_bounds.min_y > bounds.max_y || triangle_bounds.max_y < bounds.min_y {
			continue;
		}
		let mut piece = points.clone();
		for edge in 0..3 {
			let (from, to) = (triangle[edge], triangle[(edge + 1) % 3]);
			piece = keep_on_side(&piece, from, to, turn.signum());
			if piece.len() < 3 {
				break;
			}
		}
		if piece.len() >= 3 && signed_area(piece.as_flattened()).abs() > 1e-6 {
			pieces.push(counter_clockwise(piece.as_flattened()));
		}
	}
	pieces
}

fn bounds_of(points: &[[f64; 2]]) -> Box2 {
	points.iter().fold(Box2 { min_x: f64::INFINITY, min_y: f64::INFINITY, max_x: f64::NEG_INFINITY, max_y: f64::NEG_INFINITY }, |bounds, &[x, y]| Box2 {
		min_x: bounds.min_x.min(x),
		min_y: bounds.min_y.min(y),
		max_x: bounds.max_x.max(x),
		max_y: bounds.max_y.max(y),
	})
}

/// A convex polygon's part on the `side` (the sign of the turn) of the line from `from` to `to` (Sutherland-Hodgman).
fn keep_on_side(points: &[[f64; 2]], from: [f64; 2], to: [f64; 2], side: f64) -> Vec<[f64; 2]> {
	let height = |point: [f64; 2]| side * ((to[0] - from[0]) * (point[1] - from[1]) - (to[1] - from[1]) * (point[0] - from[0]));
	let mut kept = Vec::new();
	for index in 0..points.len() {
		let (a, b) = (points[index], points[(index + 1) % points.len()]);
		let (height_a, height_b) = (height(a), height(b));
		if height_a >= 0.0 {
			kept.push(a);
		}
		if (height_a < 0.0 && height_b > 0.0) || (height_a > 0.0 && height_b < 0.0) {
			let t = height_a / (height_a - height_b);
			kept.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
		}
	}
	kept
}

/// A convex counter-clockwise polygon standing from bottom to top.
fn polygon_prism(points: &[[f64; 2]], bottom: f64, top: f64) -> Polyhedron {
	let at = |[x, y]: [f64; 2], z: f64| [x, y, z];
	let mut faces: Polyhedron = vec![points.iter().map(|&point| at(point, bottom)).collect(), points.iter().rev().map(|&point| at(point, top)).collect()];
	for index in 0..points.len() {
		let (a, b) = (points[index], points[(index + 1) % points.len()]);
		faces.push(vec![at(a, bottom), at(b, bottom), at(b, top), at(a, top)]);
	}
	faces
}

/// The convex hull of points, counter-clockwise, as a flat path (monotone chain).
fn convex_hull(mut points: Vec<[f64; 2]>) -> Path {
	points.sort_by(|first, second| first[0].total_cmp(&second[0]).then(first[1].total_cmp(&second[1])));
	points.dedup_by(|first, second| (first[0] - second[0]).abs() < 1e-9 && (first[1] - second[1]).abs() < 1e-9);
	if points.len() < 3 {
		return Vec::new();
	}
	let turn = |o: [f64; 2], a: [f64; 2], b: [f64; 2]| (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
	let chain = |ordered: &mut dyn Iterator<Item = [f64; 2]>| {
		let mut chain: Vec<[f64; 2]> = Vec::new();
		for point in ordered {
			while chain.len() >= 2 && turn(chain[chain.len() - 2], chain[chain.len() - 1], point) <= 0.0 {
				chain.pop();
			}
			chain.push(point);
		}
		chain.pop();
		chain
	};
	let mut hull = chain(&mut points.iter().copied());
	hull.extend(chain(&mut points.iter().rev().copied()));
	hull.into_iter().flatten().collect()
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::geometry::circle_path;

	fn inside(paths: &[Path], point: [f64; 2]) -> bool {
		paths.iter().any(|path| contains_point(path, point))
	}

	#[test]
	fn a_source_on_the_floor_is_shadowed_by_a_sphere_on_it() {
		let occluder = Occluder::new([0.0, 0.0, 0.0], 100.0, 100.0, &circle_path(0.0, 0.0, 100.0), 1.0).unwrap();
		let floor = Plane { a: 0.0, b: 0.0, c: 0.0 };
		let within = Box2 { min_x: -1000.0, min_y: -1000.0, max_x: 1000.0, max_y: 1000.0 };
		let shadows = occluder.shadows_on([-300.0, 0.0, 0.0], floor, 1.0, &within, &within);
		assert!(inside(&shadows, [0.0, 0.0]), "the sphere's own footprint");
		assert!(inside(&shadows, [0.0, 90.0]));
		assert!(inside(&shadows, [500.0, 0.0]), "beyond it");
		assert!(!inside(&shadows, [-200.0, 0.0]), "before it");
		assert!(!inside(&shadows, [0.0, 150.0]), "beside it");
		// a source inside the sphere is not occluded by it
		assert!(occluder.shadows_on([10.0, 0.0, 0.0], floor, 1.0, &within, &within).is_empty());
	}

	fn square(x: f64, y: f64, size: f64) -> Vec<f64> {
		vec![x, y, x + size, y, x + size, y + size, x, y + size]
	}

	#[test]
	fn a_column_is_cut_to_the_outline() {
		// a wedge from the center over the quarter x >= 0, y >= 0
		let wedge = with_winding(&[0.0, 0.0, 200.0, 0.0, 200.0, 200.0, 0.0, 200.0], 1.0);
		let area = |pieces: &[Vec<[f64; 2]>]| pieces.iter().map(|piece| signed_area(piece.as_flattened())).sum::<f64>();
		let inside = convex_pieces_within(&square(50.0, 50.0, 50.0), &wedge, [0.0, 0.0]);
		assert_eq!(inside.len(), 1, "held whole");
		assert!((area(&inside) - 2500.0).abs() < 1e-6);
		assert!(convex_pieces_within(&square(-100.0, -100.0, 50.0), &wedge, [0.0, 0.0]).is_empty(), "outside it");
		let straddling = convex_pieces_within(&square(-25.0, -25.0, 50.0), &wedge, [0.0, 0.0]);
		assert!((area(&straddling) - 625.0).abs() < 1e-6, "its quarter in the wedge");
		assert!(straddling.iter().all(|piece| signed_area(piece.as_flattened()) > 0.0), "counter-clockwise");
	}

	#[test]
	fn columns_cast_no_shadow_outside_the_outline() {
		let columns: Vec<(f64, Vec<f64>)> = [-100.0, 50.0].iter().map(|&x| (100.0, square(x, -25.0, 50.0))).collect();
		// only the half x >= 0
		let half = [0.0, -300.0, 300.0, -300.0, 300.0, 300.0, 0.0, 300.0];
		let occluder = Occluder::from_columns([0.0, 0.0, 0.0], &columns, &half, 1.0).unwrap();
		let floor = Plane { a: -50.0, b: 0.0, c: 0.0 };
		let within = Box2 { min_x: -1000.0, min_y: -1000.0, max_x: 1000.0, max_y: 1000.0 };
		let shadows = occluder.shadows_on([0.0, 0.0, 200.0], floor, 1.0, &within, &within);
		assert!(inside(&shadows, [80.0, 0.0]), "under the column in the outline");
		assert!(!inside(&shadows, [-80.0, 0.0]), "none under the column cut away");
	}
}
