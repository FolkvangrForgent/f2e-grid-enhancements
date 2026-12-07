// Written and read as wasm/src/ffi/mesh.rs has them.

import * as buffers from './buffers.js';
import * as loaders from './loader.js';

// A shape's pieces (perception/visualizer/polygon-holes.js: its main outline with its holes, then each island with its own) as
// input parts: a count, then for each piece its path count and each path's point count and coordinates.
function pieceParts(shape) {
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

// floorDrops: the lit floors' drops below the source (crate/floors-codec.js floorDropsOf), or null for none.
// brightRatio: a light's (core's ratio), where a grid space's band turns from bright to dim (NaN for none); brightTurn: half the
// width of the shaders' turn there, in distance.
const meshInputParts = (
	shape,
	{offset, depthOuter = 0, depthInner = 1, normalize = false, x = 0, y = 0, radius = 1, dropRadius = radius, brightRatio = NaN, brightTurn = 0, floorDrops = null, gridCells = null}
) => [offset, depthOuter, depthInner, normalize ? 1 : 0, x, y, radius, dropRadius, brightRatio, brightTurn, ...pieceParts(shape), floorDrops ?? 0, ...cellParts(gridCells)];

// A light's grid spaces (perception/grid-spaces.js): a count, then each one's distance, point count and coordinates.
function cellParts(cells) {
	const parts = [cells?.length ?? 0];
	for (const {distance, points} of cells ?? []) {
		parts.push(distance, points.length / 2, points);
	}
	return parts;
}

// The input as one Float64Array, for a worker.
export function encodeMeshInput(shape, options) {
	const parts = meshInputParts(shape, options);
	let length = 0;
	for (const part of parts) {
		length += typeof part === 'number' ? 1 : part.length;
	}
	const encoded = new Float64Array(length);
	let offset = 0;
	for (const part of parts) {
		if (typeof part === 'number') {
			encoded[offset++] = part;
		} else {
			encoded.set(part, offset);
			offset += part.length;
		}
	}
	return encoded;
}

// {vertices, depths, drops, cellDistances, indices} as the typed arrays a PIXI geometry takes (16-bit indices while they fit); null for nothing.
export function decodeMesh(output) {
	if (!output.length) {
		return null;
	}
	const vertexCount = output[0];
	const depthsStart = 1 + 2 * vertexCount;
	const dropsStart = depthsStart + vertexCount;
	const cellDistancesStart = dropsStart + vertexCount;
	const indicesStart = cellDistancesStart + vertexCount + 1;
	const indexCount = output[cellDistancesStart + vertexCount];
	const IndexArray = vertexCount > 65535 ? Uint32Array : Uint16Array;
	return {
		vertices: Float32Array.from(output.subarray(1, depthsStart)),
		depths: Float32Array.from(output.subarray(depthsStart, dropsStart)),
		drops: Float32Array.from(output.subarray(dropsStart, cellDistancesStart)),
		cellDistances: Float32Array.from(output.subarray(cellDistancesStart, cellDistancesStart + vertexCount)),
		indices: IndexArray.from(output.subarray(indicesStart, indicesStart + indexCount))
	};
}

// Throws when the module has not loaded.
export function meshEncoded(encoded) {
	return loaders.callWasm(exports => {
		buffers.writeInput(exports, encoded);
		return decodeMesh(buffers.readOutput(exports, exports.mesh_source_shape()));
	});
}

// Throws when the module has not loaded.
export function meshShape(shape, options) {
	return loaders.callWasm(exports => {
		buffers.writeInputParts(exports, meshInputParts(shape, options));
		return decodeMesh(buffers.readOutput(exports, exports.mesh_source_shape()));
	});
}
