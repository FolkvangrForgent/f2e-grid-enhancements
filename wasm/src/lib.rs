//! The module's WebAssembly (scripts/crate/loader.js loads it). Every export is in `ffi`.

// `!(a > b)` also holds when a value is NaN; and the geometry helpers take many numbers
#![allow(clippy::neg_cmp_op_on_partial_ord, clippy::too_many_arguments)]

// talc's allocator for single-threaded WebAssembly (each worker has its own module, so its own heap)
#[cfg(all(target_family = "wasm", not(target_feature = "atomics")))]
#[global_allocator]
static ALLOCATOR: talc::wasm::WasmDynamicTalc = talc::wasm::new_wasm_dynamic_allocator();

pub mod barrier;
pub mod exposure;
pub mod ffi;
pub mod floors;
pub mod geometry;
pub mod mesh;
pub mod profile;
pub mod raycast;
pub mod reader;
pub mod scene;
