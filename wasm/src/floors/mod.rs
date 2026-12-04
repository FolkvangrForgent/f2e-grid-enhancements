//! The barrier visualizer's floor lighting. For a source, gather (asked by scripts/perception/floors/index.js) writes the floors at
//! or below it and every barrier between them and the source, as the lighting input (input.rs has its layout). That input is
//! lit on the main thread or in a worker: prepare reads it, and lit works out each floor's lit part where it is shown and
//! unites them into the lit paths.

pub mod gather;
mod input;
mod lit;
mod occluders;
mod prepare;
mod shadows;
mod visibility;

use crate::geometry::Path;
pub use lit::{FloorLit, SNAP_SCALE};

/// The lit paths of a lighting input: every floor lit and the results united.
pub fn lit_floors_from(data: &[f64]) -> Vec<Path> {
	lit::light(&prepare::prepare(data)).0
}

/// The lit paths, with each floor's lit part and its drop below the source.
pub fn lit_floors_with_drops(data: &[f64]) -> (Vec<Path>, Vec<FloorLit>) {
	lit::light(&prepare::prepare(data))
}
