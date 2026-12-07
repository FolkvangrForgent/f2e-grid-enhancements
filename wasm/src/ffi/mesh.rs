//! scripts/crate/mesh-codec.js calls this.

use super::{with_input, write_output};
use crate::mesh::{FloorDrop, MeshOptions, mesh_shape};
use crate::reader::Reader;

/// Meshes the shape in the input buffer: offset, depth outer, depth inner, normalize (0 / 1), x, y, radius, drop radius, then the pieces as
/// a count, then for each its path count (its outline, then its holes) and each path's point count and coordinates; then the
/// floors' drops as the lit floors' output ends with them (ffi/floors.rs push_floor_drops; a zero count for none). The output
/// buffer gets the vertex count, the vertices' coordinates, their depths, their drops, the index count and the indices; nothing when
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
		};
		let piece_count = reader.count();
		let pieces: Vec<_> = (0..piece_count).map(|_| reader.paths()).collect();
		let floor_count = reader.count();
		let floors: Vec<_> = (0..floor_count).map(|_| FloorDrop { drop: [reader.value(), reader.value(), reader.value()], paths: reader.paths() }).collect();
		mesh_shape(&pieces, &options, &floors)
	});
	write_output(|output| {
		if let Some(mesh) = mesh {
			output.push(mesh.depths.len() as f64);
			output.extend_from_slice(&mesh.vertices);
			output.extend_from_slice(&mesh.depths);
			output.extend_from_slice(&mesh.drops);
			output.push(mesh.indices.len() as f64);
			output.extend(mesh.indices.iter().map(|index| *index as f64));
		}
	})
}
