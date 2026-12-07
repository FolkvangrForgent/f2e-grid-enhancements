//! scripts/crate/mesh-codec.js calls this.

use super::{with_input, write_output};
use crate::mesh::{Cell, FloorDrop, MeshOptions, mesh_shape};
use crate::reader::Reader;

/// Meshes the shape in the input buffer: offset, depth outer, depth inner, normalize (0 / 1), x, y, radius, drop radius, bright
/// ratio (NaN for none), the half width of the turn from bright to dim, then the pieces as
/// a count, then for each its path count (its outline, then its holes) and each path's point count and coordinates; then the
/// floors' drops as the lit floors' output ends with them (ffi/floors.rs push_floor_drops; a zero count for none); then the
/// grid spaces of a light drawn by them as a count, then for each its distance, point count and coordinates. The output buffer
/// gets the vertex count, the vertices' coordinates, their depths, their drops, their grid spaces' distances (−1 for none), the index count and the indices; nothing when
/// nothing is left to mesh. Returns how many f64s it holds.
#[unsafe(no_mangle)]
pub extern "C" fn mesh_source_shape() -> usize {
	let mesh = with_input(|input| {
		let mut reader = Reader::new(input);
		let options = MeshOptions {
			offset: reader.value(),
			depth_outer: reader.value(),
			depth_inner: reader.value(),
			normalize: reader.flag(),
			x: reader.value(),
			y: reader.value(),
			radius: reader.value(),
			drop_radius: reader.value(),
			bright_ratio: reader.value(),
			bright_turn: reader.value(),
		};
		let piece_count = reader.count();
		let pieces: Vec<_> = (0..piece_count).map(|_| reader.paths()).collect();
		let floor_count = reader.count();
		let floors: Vec<_> = (0..floor_count).map(|_| FloorDrop { drop: [reader.value(), reader.value(), reader.value()], paths: reader.paths() }).collect();
		let cell_count = reader.count();
		let cells: Vec<_> = (0..cell_count)
			.map(|_| {
				let distance = reader.value();
				let point_count = reader.count();
				Cell { distance, path: reader.take(2 * point_count).to_vec() }
			})
			.collect();
		mesh_shape(&pieces, &options, &floors, &cells)
	});
	write_output(|output| {
		if let Some(mesh) = mesh {
			output.push(mesh.depths.len() as f64);
			output.extend_from_slice(&mesh.vertices);
			output.extend_from_slice(&mesh.depths);
			output.extend_from_slice(&mesh.drops);
			output.extend_from_slice(&mesh.cell_distances);
			output.push(mesh.indices.len() as f64);
			output.extend(mesh.indices.iter().map(|index| *index as f64));
		}
	})
}
