// Written and read as wasm/src/ffi/mesh.rs has them.

import * as buffers from './buffers.js';
import * as loaders from './loader.js';

// A shape's pieces (perception/visualizer/polygon-holes.js: its main outline with its holes, then each island with its own) as
// input parts: a count, then for each piece its path count and each path's point count and coordinates.
export function pieceParts(shape) {
	const parts = [];
	const pieces = [shape, ...(shape.islands ?? [])].filter(piece => piece.points?.length >= 6);
	parts.push(pieces.length);
	for (const piece of pieces) {
		const paths = [piece.points, ...(piece.holes ?? []).map(hole => hole.points)].filter(points => points.length >= 6);
		parts.push(paths.length);
		for (const points of paths) {
			parts.push(points.length / 2, points);
		}
	}
	return parts;
}

export const meshInputParts = (shape, {offset, depthOuter = 0, depthInner = 1, normalize = false, x = 0, y = 0, radius = 1}) => [
	offset,
	depthOuter,
	depthInner,
	normalize ? 1 : 0,
	x,
	y,
	radius,
	...pieceParts(shape)
];

// {vertices, depths, indices} as the typed arrays a PIXI geometry takes (16-bit indices while they fit); null for nothing.
export function decodeMesh(output) {
	if (!output.length) {
		return null;
	}
	const vertexCount = output[0];
	const depthsStart = 1 + 2 * vertexCount;
	const indicesStart = depthsStart + vertexCount + 1;
	const indexCount = output[depthsStart + vertexCount];
	const IndexArray = vertexCount > 65535 ? Uint32Array : Uint16Array;
	return {
		vertices: Float32Array.from(output.subarray(1, depthsStart)),
		depths: Float32Array.from(output.subarray(depthsStart, depthsStart + vertexCount)),
		indices: IndexArray.from(output.subarray(indicesStart, indicesStart + indexCount))
	};
}

// Throws when the module has not loaded.
export function meshShape(shape, options) {
	return loaders.callWasm(exports => {
		buffers.writeInputParts(exports, meshInputParts(shape, options));
		return decodeMesh(buffers.readOutput(exports, exports.mesh_source_shape()));
	});
}
