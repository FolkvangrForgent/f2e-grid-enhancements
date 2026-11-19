//! Plane geometry in pixels. A path is flat: [x0, y0, x1, y1, ...]; in a list of paths, outlines have a positive signed area
//! and holes a negative one.

pub mod boolean;
pub mod edges;
pub mod polygon;

pub use boolean::*;
pub use polygon::*;

pub type Path = Vec<f64>;

/// z = a + b x + c y: elevation over the plan (x, y in pixels).
#[derive(Clone, Copy, Debug)]
pub struct Plane {
	pub a: f64,
	pub b: f64,
	pub c: f64,
}

impl Plane {
	pub fn height(&self, x: f64, y: f64) -> f64 {
		self.a + self.b * x + self.c * y
	}
}

#[derive(Clone, Copy, Debug)]
pub struct Box2 {
	pub min_x: f64,
	pub min_y: f64,
	pub max_x: f64,
	pub max_y: f64,
}

impl Box2 {
	/// Around nothing: growing it to hold a point gives that point's box.
	pub const EMPTY: Box2 = Box2 { min_x: f64::INFINITY, min_y: f64::INFINITY, max_x: f64::NEG_INFINITY, max_y: f64::NEG_INFINITY };

	pub fn padded(self, padding: f64) -> Box2 {
		Box2 { min_x: self.min_x - padding, min_y: self.min_y - padding, max_x: self.max_x + padding, max_y: self.max_y + padding }
	}

	/// Whether the boxes overlap or touch.
	pub fn overlaps(&self, other: &Box2) -> bool {
		self.min_x <= other.max_x && other.min_x <= self.max_x && self.min_y <= other.max_y && other.min_y <= self.max_y
	}
}
/// The length of (x, y). f64::hypot has no WebAssembly instruction and becomes a slow software routine; these values are
/// pixels and grid units, nowhere near the range its overflow guard is for. An infinite part gives infinity even beside a NaN,
/// as hypot does (an unbounded wall's vertical gap, for one).
pub fn length_2d(x: f64, y: f64) -> f64 {
	if x.is_infinite() || y.is_infinite() {
		return f64::INFINITY;
	}
	(x * x + y * y).sqrt()
}

/// The length of (x, y, z), as length_2d.
pub fn length_3d(x: f64, y: f64, z: f64) -> f64 {
	if x.is_infinite() || y.is_infinite() || z.is_infinite() {
		return f64::INFINITY;
	}
	(x * x + y * y + z * z).sqrt()
}

pub fn distance_to_segment(x: f64, y: f64, sx: f64, sy: f64, ex: f64, ey: f64) -> f64 {
	let (edge_x, edge_y) = (ex - sx, ey - sy);
	let length_squared = edge_x * edge_x + edge_y * edge_y;
	let along = if length_squared > 0.0 { (((x - sx) * edge_x + (y - sy) * edge_y) / length_squared).clamp(0.0, 1.0) } else { 0.0 };
	length_2d(sx + edge_x * along - x, sy + edge_y * along - y)
}

pub fn bounding_box_of_points<'a>(points: impl IntoIterator<Item = &'a [f64; 2]>) -> Box2 {
	let mut bounds = Box2::EMPTY;
	for point in points {
		bounds.min_x = bounds.min_x.min(point[0]);
		bounds.max_x = bounds.max_x.max(point[0]);
		bounds.min_y = bounds.min_y.min(point[1]);
		bounds.max_y = bounds.max_y.max(point[1]);
	}
	bounds
}

/// The box around some flat paths, grown by `padding`.
pub fn bounding_box<'a>(paths: impl IntoIterator<Item = &'a Path>, padding: f64) -> Box2 {
	bounding_box_of_points(paths.into_iter().flat_map(|path| path.as_chunks::<2>().0)).padded(padding)
}
