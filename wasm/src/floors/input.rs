//! The lighting input as prepare reads it: the source and what it sees (vertical barriers: walls' elevation ranges and stretches
//! of region sides; horizontal ones: region faces), and the floors. gather writes the buffer, laid out as SourceView says.

use super::occluders::Occluder;
use super::visibility::Polygons;
use crate::geometry::{Box2, Directions, Path, Plane, bounding_box, directions_to, path_from_box};
use std::cell::RefCell;
use std::collections::HashMap;

pub struct Vertical {
	pub ax: f64,
	pub ay: f64,
	pub bx: f64,
	pub by: f64,
	pub bottom: f64,
	pub top: f64,
	pub bottom_b: f64,
	pub top_b: f64,
	pub limited: bool,
	pub document: f64,
	/// how far from the source an attenuated barrier lets it through (pixels); infinite when it restricts outright
	pub reach: f64,
}

pub struct Horizontal {
	pub limited: bool,
	pub document: f64,
	pub reach: f64,
	/// a sloped face's plane, lowered a hair (barrier/seen.rs); None for a flat face
	pub plane: Option<Plane>,
	/// a flat face's elevation, lowered a hair
	pub elevation: f64,
	/// its primitive's box in the scene index
	pub bounds: Box2,
	/// a sloped face's paths, or a flat face's region area
	pub paths: Vec<Path>,
}

/// A floor at or below the source (flat ones by height, each roof face on its own), with where it is a floor.
pub struct Floor {
	pub plane: Plane,
	pub area: Vec<Path>,
	pub bounds: Box2,
	/// a roof face's region, or -1 for a flat floor (the faces of one roof never overlap)
	pub document: f64,
	/// whether it is lit (a roof not shown, or seen only through its own face that blocks the source, is not)
	pub is_lit: bool,
	/// the region whose faces and sides are passed over (a convex roof's face seen from above its plane), or -1
	pub own_solid: f64,
}

// The floor lighting's input buffer (read with reader::Reader), laid out as flat f64s:
// - sx, sy, sz, box minX, minY, maxX, maxY, farthest, pixels per grid unit
// - vertical count, then each: ax, ay, bx, by, bottom, top, bottomB, topB, limited (0 / 1), document, reach
// - horizontal count, then each: limited, document, reach, sloped (0 / 1), a, b, c, elevation, bounds minX, minY, maxX, maxY, paths
// - base elevation
// - flat floor count, then each: height, the paths of its regions' areas (united here)
// - roof face count, then each: a, b, c, document, lit (0 / 1), convex solid (0 / 1), paths
// - occluder count, then each: center x, y, elevation, radius in plan (pixels), radius on the vertical (elevation units,
//   infinite when unbounded), its outline as paths (one), then its grid-space columns (count, then each: half height in
//   elevation units, its plan path as paths (one)), none for a volume not by grid spaces
// - sphere reach (pixels): a light's or darkness's radius, which it casts onto surfaces within in 3D; infinite for the rest
//
// Paths are a count, then each path's point count and its coordinates.
pub struct SourceView {
	pub sx: f64,
	pub sy: f64,
	pub sz: f64,
	pub bounds: Box2,
	pub farthest: f64,
	pub pixels_per_unit: f64,
	pub verticals: Vec<Vertical>,
	pub horizontals: Vec<Horizontal>,
	/// source volumes restricting the source's type (occluders.rs)
	pub occluders: Vec<Occluder>,
	/// a light's or darkness's radius (pixels): it reaches a floor only within its sphere; infinite for the rest
	pub sphere_reach: f64,
	// directions from the source, worked out once for all floors
	pub vertical_directions: RefCell<Vec<Option<Option<Directions>>>>,
	pub horizontal_directions: RefCell<Vec<Option<Option<Directions>>>>,
	// visibility polygons by the segments they are made of
	pub polygons: RefCell<HashMap<Vec<u64>, std::rc::Rc<Polygons>>>,
}

impl SourceView {
	pub fn vertical_directions(&self, index: usize) -> Option<Directions> {
		*self.vertical_directions.borrow_mut()[index].get_or_insert_with(|| {
			let vertical = &self.verticals[index];
			directions_to(self.sx, self.sy, &[vertical.ax, vertical.ay, vertical.bx, vertical.by])
		})
	}

	pub fn horizontal_directions(&self, index: usize) -> Option<Directions> {
		*self.horizontal_directions.borrow_mut()[index].get_or_insert_with(|| {
			let corners = path_from_box(&bounding_box(self.horizontals[index].paths.iter(), 0.0));
			directions_to(self.sx, self.sy, &corners)
		})
	}
}

/// What one source's lighting starts from: the barriers seen, and the floors with where each is a floor.
pub struct Prepared {
	pub scene: SourceView,
	pub floors: Vec<Floor>,
	pub base_elevation: f64,
	/// every floor's area: the base floor shows everywhere else
	pub all_claimed: Vec<Path>,
}
