//! scripts/crate/exposure-codec.js calls it.

use super::{push_pieces, with_input, write_output};
use crate::exposure::surface_exposure as exposed_surfaces;

/// Core's elevated surface exposure for the source in the input buffer (exposure.rs has its layout), into the output buffer
/// as pieces (push_pieces).
#[unsafe(no_mangle)]
pub extern "C" fn surface_exposure() -> usize {
	let pieces = with_input(exposed_surfaces);
	write_output(|output| push_pieces(output, &pieces))
}
