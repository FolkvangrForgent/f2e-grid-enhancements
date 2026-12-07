//! Floor lighting: gather writes a source's floors and the barriers between as the input (input.rs), which prepare reads and
//! lit turns into the lit paths, on the main thread or in a worker.

pub mod gather;
mod input;
mod lit;
mod occluders;
mod prepare;
mod shadows;
mod visibility;

use crate::geometry::Path;
pub use lit::{FloorLit, SNAP_SCALE};

/// The lit paths, with each floor's lit part and its drop below the source.
pub fn lit_floors_with_drops(data: &[f64]) -> (Vec<Path>, Vec<FloorLit>) {
	lit::light(&prepare::prepare(data))
}
