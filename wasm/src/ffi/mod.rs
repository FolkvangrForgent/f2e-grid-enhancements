//! Every function the module's scripts call. They take and give flat f64s through one input and one output buffer:
//! JavaScript writes the input buffer (input_buffer), calls an export, and reads as many f64s from the output buffer
//! (output_buffer) as the export returns.

pub mod raycast;
pub mod scene;

use std::cell::RefCell;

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
