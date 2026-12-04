// Meshing a source's shape, with its holes and islands, in the crate (wasm/src/mesh.rs) as core's PolygonMesher meshes a
// plain outline: inset in passes for the soft edge, the depth running from the outline inwards, holes softened too.

import * as caches from '../../cache.js';
import * as loaders from '../../crate/loader.js';
import * as meshCodec from '../../crate/mesh-codec.js';
import * as logs from '../../foundry/log.js';
import * as workers from '../floors/workers.js';
import * as shapeValidity from '../shape-validity.js';

// The geometry for a shape, as the source's _updateGeometry needs it: offset for its soft edge, normalized to its radius; a
// light's with the drops of the floors it lights, so its shaders measure distance in 3D (light-shaders.js).
export function meshOptions(source, shape) {
	const {x, y} = shape.origin;
	const radius = shape.config.radius;
	const offset = source._flags.renderSoftEdges ? source.constructor.EDGE_OFFSET * (canvas.scene._source.grid.size / 100) : 0;
	const isLight = source.constructor.sourceType === 'light';
	const floorDrops = isLight ? (shape.floorDrops ?? null) : null;
	const gridCells = isLight && shape.gridCells?.length ? shape.gridCells : null;
	// drops in the light's own radius, its sphere's: core caps the shape's at the scene's size
	const dropRadius = source.radius > 0 && Number.isFinite(source.radius) ? source.radius : radius;
	return {offset, normalize: true, x, y, radius, dropRadius, floorDrops, gridCells};
}

// Sets the source's geometry from a mesh, as core's _updateGeometry does from its mesher's.
export function setSourceGeometry(source, shape, mesh) {
	const {x, y, radius} = meshOptions(source, shape);
	source._geometry = writeGeometry(source._geometry, mesh);
	const bounds = new PIXI.Rectangle(0, 0, 0, 0);
	const shapeBounds = shape instanceof foundry.canvas.geometry.PointSourcePolygon ? shape.bounds : shape.getBounds();
	bounds.x = (shapeBounds.x - x) / radius;
	bounds.y = (shapeBounds.y - y) / radius;
	bounds.width = shapeBounds.width / radius;
	bounds.height = shapeBounds.height / radius;
	if (source._geometry.bounds) {
		source._geometry.bounds.copyFrom(bounds);
	} else {
		source._geometry.bounds = bounds;
	}
}

// Shapes with at most this many points are meshed at once: a worker's round trip is not worth it.
const MAX_POINTS_MESHED_AT_ONCE = 256;

// Meshes by what they were made from (the encoded input: the options and every point), so a source made again with the same
// shape (its colour changed, a barrier changed elsewhere in its reach) shows the same mesh at once.
const meshByInput = caches.leastRecentlyUsed(128);

// Two 32-bit FNV-1a hashes of the input's bytes, with its length.
function inputKey(encoded) {
	const bytes = new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength);
	let first = 0x811c9dc5;
	let second = 0x01000193;
	for (let index = 0; index < bytes.length; index++) {
		first = Math.imul(first ^ bytes[index], 0x01000193);
		second = Math.imul(second ^ bytes[index], 0x811c9dc5);
	}
	return `${encoded.length}:${first >>> 0}:${second >>> 0}`;
}

const pointCount = shape =>
	[shape, ...(shape.islands ?? [])].reduce((count, piece) => count + piece.points.length / 2 + (piece.holes ?? []).reduce((holes, hole) => holes + hole.points.length / 2, 0), 0);
const drawnShapeOf = source => source._visualShape ?? source.shape;

// Meshes the source's shape and sets its geometry; false when the crate cannot (not loaded, a zero radius, nothing left to
// mesh, or it failed), for core's mesher to. A source's first mesh of a large shape (the canvas drawn, the view changed) is
// made in the workers while they are up: until it arrives the shape shows meshed without its soft edge, which needs no
// insets, and then the source's geometry is made again (shape-validity.js). A source that has a mesh is meshed again at once,
// so its edge never flickers to the stand-in as it changes.
export function updateSourceGeometry(source, shape) {
	if (!loaders.isWasmReady() || !shape?.points || !(shape.config?.radius > 0)) {
		return false;
	}
	const options = meshOptions(source, shape);
	let mesh;
	try {
		const encoded = meshCodec.encodeMeshInput(shape, options);
		const key = inputKey(encoded);
		mesh = meshByInput.get(key);
		if (!mesh && !source._geometry && options.offset && workers.areFloorsWorkersReady() && pointCount(shape) > MAX_POINTS_MESHED_AT_ONCE) {
			queueWorkerMesh(source, {shape, encoded, key});
			mesh = meshCodec.meshShape(shape, {...options, offset: 0});
		} else if (!mesh) {
			mesh = meshCodec.meshEncoded(encoded);
			if (mesh) {
				meshByInput.set(key, mesh);
			}
		}
	} catch (error) {
		logs.warn('could not mesh a source; using core', error);
		return false;
	}
	if (!mesh) {
		return false;
	}
	setSourceGeometry(source, shape, mesh);
	return true;
}

// One mesh job running per source and the newest waiting; older waiting ones are dropped, since only its latest shape matters.
const jobsBySource = new WeakMap();

function queueWorkerMesh(source, task) {
	let job = jobsBySource.get(source);
	if (!job) {
		jobsBySource.set(source, (job = {running: false, next: null}));
	}
	if (job.running) {
		job.next = task;
		return;
	}
	runWorkerMesh(source, job, task);
}

async function runWorkerMesh(source, job, {shape, encoded, key}) {
	job.running = true;
	try {
		const mesh = meshCodec.decodeMesh(await workers.meshInWorkers(encoded));
		if (mesh) {
			meshByInput.set(key, mesh);
			// only for the shape it still shows
			if (drawnShapeOf(source) === shape) {
				shapeValidity.markGeometryChanged(source);
			}
		}
	} catch (error) {
		logs.warn('a worker could not mesh a source', error);
	} finally {
		job.running = false;
		const waiting = job.next;
		job.next = null;
		if (waiting && drawnShapeOf(source) === waiting.shape && workers.areFloorsWorkersReady()) {
			runWorkerMesh(source, job, waiting);
		}
	}
}

// The layout core's mesher makes (PolygonMesher, not interleaved), with each vertex's drop (aDropValue) and grid space's
// distance (aCellDistance, −1 for none): updated in place when the source has one.
// (PIXI's getBuffer throws for an attribute the geometry lacks)
const bufferOf = (geometry, name) => (geometry?.attributes[name] ? geometry.getBuffer(name) : null);

function writeGeometry(geometry, {vertices, depths, drops, cellDistances, indices}) {
	const depthBuffer = bufferOf(geometry, 'aDepthValue');
	const dropBuffer = bufferOf(geometry, 'aDropValue');
	const cellDistanceBuffer = bufferOf(geometry, 'aCellDistance');
	if (geometry && depthBuffer && dropBuffer && cellDistanceBuffer) {
		geometry.getBuffer('aVertexPosition').update(vertices);
		depthBuffer.update(depths);
		dropBuffer.update(drops);
		cellDistanceBuffer.update(cellDistances);
		geometry.getIndex().update(indices);
		return geometry;
	}
	return new PIXI.Geometry()
		.addAttribute('aVertexPosition', vertices, 2)
		.addAttribute('aTextureCoord', [0, 0, 0, 1, 1, 1, 1, 0], 2)
		.addAttribute('aDepthValue', depths, 1)
		.addAttribute('aDropValue', drops, 1)
		.addAttribute('aCellDistance', cellDistances, 1)
		.addIndex(indices);
}

// A geometry core's mesher made gets zero drops (the light on its own plane) and no grid spaces (−1), which the 3D shaders read
// (light-shaders.js).
export function addZeroDrops(geometry) {
	const positions = bufferOf(geometry, 'aVertexPosition');
	if (!positions) {
		return;
	}
	const vertexCount = positions.data.length / 2;
	for (const [name, value] of [
		['aDropValue', 0],
		['aCellDistance', -1]
	]) {
		const buffer = bufferOf(geometry, name);
		if (!buffer) {
			geometry.addAttribute(name, new Float32Array(vertexCount).fill(value), 1);
		} else if (buffer.data.length !== vertexCount) {
			buffer.update(new Float32Array(vertexCount).fill(value));
		}
	}
}
