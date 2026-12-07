// Meshing a source's shape, with its holes and islands, in the crate (wasm/src/mesh.rs) as core's PolygonMesher meshes a
// plain outline: inset in passes for the soft edge, the depth running from the outline inwards, holes softened too.

import * as caches from '../../cache.js';
import * as meshCodec from '../../crate/mesh-codec.js';
import * as logs from '../../foundry/log.js';
import * as workers from '../workers/index.js';
import * as shapeValidity from '../shape-validity.js';

// As core's _updateGeometry meshes: offset for the soft edge, normalized to the radius; a light's with its floors' drops.
function meshOptions(source, shape) {
	const {x, y} = shape.origin;
	const radius = shape.config.radius;
	const offset = source._flags.renderSoftEdges ? source.constructor.EDGE_OFFSET * (canvas.scene._source.grid.size / 100) : 0;
	const isLight = source.constructor.sourceType === 'light';
	const floorDrops = isLight ? (shape.floorDrops ?? null) : null;
	const gridCells = isLight && shape.gridCells?.length ? shape.gridCells : null;
	// drops in the light's own radius, its sphere's: core caps the shape's at the scene's size
	const dropRadius = source.radius > 0 && Number.isFinite(source.radius) ? source.radius : radius;
	const brightRatio = gridCells && Number.isFinite(source.ratio) ? source.ratio : NaN;
	// the wider of core's illumination and coloration turns: smoothstep(ratio * (0.99 − 0.7a), ratio * (1.01 + 0.7a)) and
	// smoothstep(ratio * (0.98 − 0.25a), ratio * (1.02 + 0.25a)), for attenuation a
	// a Light by Grid Distance light ignores it (grid-spaces.js)
	const attenuation = gridCells ? 0 : (source.data.attenuation ?? 0);
	const brightTurn = Number.isFinite(brightRatio) ? brightRatio * Math.max(0.01 + 0.7 * attenuation, 0.02 + 0.25 * attenuation) : 0;
	return {offset, normalize: true, x, y, radius, dropRadius, brightRatio, brightTurn, floorDrops, gridCells};
}

// Sets the source's geometry from a mesh, as core's _updateGeometry does from its mesher's.
function setSourceGeometry(source, shape, mesh) {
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

// a worker's round trip is not worth it for fewer
const MAX_POINTS_MESHED_AT_ONCE = 256;

// by the encoded input, so a source made again with the same shape (a colour change) shows its mesh at once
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

// False leaves it to core's mesher. A source's first mesh of a large shape is made in the workers, showing the shape without
// its soft edge until it arrives; a source that has a mesh is meshed at once, so its edge never flickers to that stand-in.
export function updateSourceGeometry(source, shape) {
	if (!shape?.points || !(shape.config?.radius > 0)) {
		return false;
	}
	const options = meshOptions(source, shape);
	let mesh;
	try {
		const encoded = meshCodec.encodeMeshInput(shape, options);
		const key = inputKey(encoded);
		mesh = meshByInput.get(key);
		if (!mesh && !source._geometry && options.offset && workers.areWorkersReady() && pointCount(shape) > MAX_POINTS_MESHED_AT_ONCE) {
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

const queueWorkerMesh = workers.latestJobQueue({
	run: meshInWorkers,
	// only for the shape it still shows
	canRunWaiting: (source, task) => drawnShapeOf(source) === task.shape && workers.areWorkersReady(),
	jobsByKey: new WeakMap()
});

async function meshInWorkers(source, {shape, encoded, key}) {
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
	}
}

// PIXI's getBuffer throws for an attribute the geometry lacks
const bufferOf = (geometry, name) => (geometry?.attributes[name] ? geometry.getBuffer(name) : null);

// Core's PolygonMesher layout plus aDropValue and aCellDistance (−1 for none), updated in place when it has one.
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

// For a geometry core's mesher made, which the 3D shaders still read.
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
