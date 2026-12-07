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
pub use lit::SNAP_SCALE;

/// The lit paths of a lighting input: every floor lit and the results united.
pub fn lit_floors_from(data: &[f64]) -> Vec<Path> {
	lit::light(&prepare::prepare(data))
}
