//! Every function the module's scripts call. They take and give flat f64s through one input and one output buffer:
//! JavaScript writes the input buffer (input_buffer), calls an export, and reads as many f64s from the output buffer
//! (output_buffer) as the export returns.

pub mod exposure;
pub mod floors;
pub mod mesh;
pub mod raycast;
pub mod scene;

use crate::geometry::Path;
use std::cell::RefCell;

/// The version of every buffer layout JavaScript and the crate exchange. Bumped whenever one changes, so
/// scripts/crate/loader.js refuses a crate from another build rather than misreading it.
pub const ABI_VERSION: u32 = 10;

thread_local! {
	/// what JavaScript writes uploads and queries into
	static INPUT: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
	/// what results are written into
	static OUTPUT: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

fn with_input<T>(run: impl FnOnce(&[f64]) -> T) -> T {
	INPUT.with(|input| run(&input.borrow()))
}

/// The output buffer, cleared, for `write` to fill; returns how many f64s it then holds.
fn write_output(write: impl FnOnce(&mut Vec<f64>)) -> usize {
	OUTPUT.with(|output| {
		let mut output = output.borrow_mut();
		output.clear();
		write(&mut output);
		output.len()
	})
}

/// Paths as a count, then each path's point count and its coordinates.
fn push_paths(output: &mut Vec<f64>, paths: &[Path]) {
	output.push(paths.len() as f64);
	for path in paths {
		output.push((path.len() / 2) as f64);
		output.extend_from_slice(path);
	}
}

/// Pieces as a count, then for each piece its path count (its outline, then its holes) and each path's point count and
/// coordinates.
fn push_pieces(output: &mut Vec<f64>, pieces: &[Vec<Path>]) {
	output.push(pieces.len() as f64);
	for piece in pieces {
		output.push(piece.len() as f64);
		for path in piece {
			output.push((path.len() / 2) as f64);
			output.extend_from_slice(path);
		}
	}
}

#[unsafe(no_mangle)]
pub extern "C" fn abi_version() -> u32 {
	ABI_VERSION
}

/// The input buffer, grown to hold `length` f64s, for JavaScript to write into. Shared by uploads, queries and the floor
/// lighting.
#[unsafe(no_mangle)]
pub extern "C" fn input_buffer(length: usize) -> *mut f64 {
	INPUT.with(|input| {
		let mut input = input.borrow_mut();
		input.resize(length, 0.0);
		input.as_mut_ptr()
	})
}

#[unsafe(no_mangle)]
pub extern "C" fn output_buffer() -> *const f64 {
	OUTPUT.with(|output| output.borrow().as_ptr())
}
