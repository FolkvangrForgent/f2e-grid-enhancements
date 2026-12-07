//! Meshes one outline (a text file of x, y, radius, then the outline's coordinates) natively and prints the time per mesh:
//! cargo run --release --example meshbench --features profile -- shape.txt
use f2e_grid::mesh::{MeshOptions, mesh_shape};
fn main() {
	let text = std::fs::read_to_string(std::env::args().nth(1).expect("file")).unwrap();
	let values: Vec<f64> = text.split_whitespace().map(|v| v.parse().unwrap()).collect();
	let (x, y, radius) = (values[0], values[1], values[2]);
	let pieces = vec![vec![values[3..].to_vec()]];
	let options = MeshOptions { offset: -8.0, depth_outer: 0.0, depth_inner: 1.0, normalize: true, x, y, radius, drop_radius: radius, bright_ratio: f64::NAN, bright_turn: 0.0 };
	let started = std::time::Instant::now();
	let mut vertices = 0;
	for _ in 0..100 {
		vertices = mesh_shape(&pieces, &options, &[], &[]).unwrap().depths.len();
	}
	println!("{:.3} ms per mesh, {vertices} vertices", started.elapsed().as_secs_f64() * 10.0);
	#[cfg(feature = "profile")]
	for (name, ms, count) in f2e_grid::profile::take() {
		println!("{name}: {:.3} ms over {count}", ms / 100.0);
	}
}
