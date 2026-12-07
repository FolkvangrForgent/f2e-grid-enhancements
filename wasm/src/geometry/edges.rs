//! Edge arrays, flat: startX, startY, endX, endY, outward unit normal X, Y (scripts/geometry/edges.js writes them); where a
//! ray crosses a segment, and whether a point is inside edges.

use super::distance_to_segment;

pub const EDGE_STRIDE: usize = 6;
pub const EDGE_END_X: usize = 2;
pub const EDGE_END_Y: usize = 3;
pub const EDGE_NORMAL_X: usize = 4;
pub const EDGE_NORMAL_Y: usize = 5;

/// Where a ray A-B crosses a segment C-D, with which side of the ray's line each end of the segment is on (0: on it).
pub struct Crossing {
	pub t: f64,
	pub start_side: f64,
	pub end_side: f64,
}

impl Crossing {
	/// Through an end of the segment (a polygon corner).
	pub fn is_corner(&self) -> bool {
		self.start_side == 0.0 || self.end_side == 0.0
	}

	/// Through a corner only the edge whose other end is on the ray's positive side counts, so a polygon is crossed once there,
	/// and a graze is an entry and an exit or nothing.
	pub fn is_counted(&self) -> bool {
		!self.is_corner() || self.start_side + self.end_side > 0.0
	}
}

/// t along A-B, or None: foundry.utils.lineSegmentIntersection's tests (an endpoint touch crosses, a collinear pair does not).
pub fn crossing(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, dx: f64, dy: f64) -> Option<Crossing> {
	let side_c = (ay - cy) * (bx - cx) - (ax - cx) * (by - cy);
	let side_d = (ay - dy) * (bx - dx) - (ax - dx) * (by - dy);
	if (side_c == 0.0 && side_d == 0.0) || side_c * side_d > 0.0 {
		return None;
	}
	let side_a = (cy - ay) * (dx - ax) - (cx - ax) * (dy - ay);
	let side_b = (cy - by) * (dx - bx) - (cx - bx) * (dy - by);
	if side_a * side_b > 0.0 {
		return None;
	}
	let t = ((dx - cx) * (ay - cy) - (dy - cy) * (ax - cx)) / ((dy - cy) * (bx - ax) - (dx - cx) * (by - ay));
	Some(Crossing { t, start_side: side_c, end_side: side_d })
}

/// Even-odd. A point exactly on the outline is moved a hair along the ray (nudge 1) or back (-1), then a smaller hair to the
/// ray's positive side, as the crossings settle it. (dx, dy) is the ray's horizontal direction.
pub fn is_point_inside_edges_toward(edges: &[f64], x: f64, y: f64, dx: f64, dy: f64, nudge: f64) -> bool {
	let test = InsideTest::new(x, y, dx, dy, nudge);
	edges.as_chunks::<EDGE_STRIDE>().0.iter().fold(false, |inside, edge| inside ^ test.edge_flips(edge))
}

/// is_point_inside_edges_toward one edge at a time: the point is inside when an odd number of edges flip it, in any order.
/// Only an edge spanning the point's y (its box reaching y) and reaching x - 1 or further right can flip it, so an index of
/// edge boxes may hand it just those.
pub struct InsideTest {
	x: f64,
	y: f64,
	dx: f64,
	dy: f64,
	nudge_x: f64,
	nudge_y: f64,
	vertex_above_at_y: bool,
}

impl InsideTest {
	pub fn new(x: f64, y: f64, dx: f64, dy: f64, nudge: f64) -> InsideTest {
		let (nudge_x, nudge_y) = (nudge * dx, nudge * dy);
		// whether a vertex at exactly y is above the point after both hairs (the positive side is (dy, -dx))
		let vertex_above_at_y = nudge_y < 0.0 || (nudge_y == 0.0 && dx > 0.0);
		InsideTest { x, y, dx, dy, nudge_x, nudge_y, vertex_above_at_y }
	}

	/// The box any edge that can flip the point overlaps: minX, minY, minZ, maxX, maxY, maxZ (z unbounded).
	pub fn candidate_box(&self) -> [f64; 6] {
		[self.x - 1.0, self.y, f64::NEG_INFINITY, f64::INFINITY, self.y, f64::INFINITY]
	}

	pub fn edge_flips(&self, edge: &[f64]) -> bool {
		let (x, y) = (self.x, self.y);
		let (start_x, start_y, end_y) = (edge[0], edge[1], edge[EDGE_END_Y]);
		let start_above = start_y > y || (start_y == y && self.vertex_above_at_y);
		let end_above = end_y > y || (end_y == y && self.vertex_above_at_y);
		if start_above == end_above {
			return false;
		}
		let edge_x = edge[EDGE_END_X] - start_x;
		let edge_y = end_y - start_y;
		let mut side = edge_x * (y - start_y) - (x - start_x) * edge_y;
		if side == 0.0 {
			side = edge_x * self.nudge_y - self.nudge_x * edge_y;
		}
		if side == 0.0 {
			side = -(edge_x * self.dx + edge_y * self.dy);
		}
		side * edge_y > 0.0
	}
}

pub fn distance_to_edges(edges: &[f64], x: f64, y: f64) -> f64 {
	edges.as_chunks::<EDGE_STRIDE>().0.iter().map(|edge| distance_to_segment(x, y, edge[0], edge[1], edge[EDGE_END_X], edge[EDGE_END_Y])).fold(f64::INFINITY, f64::min)
}
