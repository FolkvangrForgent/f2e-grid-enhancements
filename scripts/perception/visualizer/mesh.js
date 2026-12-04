// Meshing a source's shape, with its holes and islands, in the crate (wasm/src/mesh.rs) as core's PolygonMesher meshes a
// plain outline: inset in passes for the soft edge, the depth running from the outline inwards, holes softened too.

import * as loaders from '../../crate/loader.js';
import * as meshCodec from '../../crate/mesh-codec.js';
import * as logs from '../../foundry/log.js';

// The geometry for a shape, as the source's _updateGeometry needs it: offset for its soft edge, normalized to its radius.
export function meshOptions(source, shape) {
	const {x, y} = shape.origin;
	const radius = shape.config.radius;
	const offset = source._flags.renderSoftEdges ? source.constructor.EDGE_OFFSET * (canvas.scene._source.grid.size / 100) : 0;
	return {offset, normalize: true, x, y, radius};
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

// Meshes the source's shape and sets its geometry; false when the crate cannot (not loaded, a zero radius, nothing left to
// mesh, or it failed), for core's mesher to.
export function updateSourceGeometry(source, shape) {
	if (!loaders.isWasmReady() || !shape?.points || !(shape.config?.radius > 0)) {
		return false;
	}
	let mesh;
	try {
		mesh = meshCodec.meshShape(shape, meshOptions(source, shape));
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

// The layout core's mesher makes (PolygonMesher, not interleaved): updated in place when the source has one.
function writeGeometry(geometry, {vertices, depths, indices}) {
	const depthBuffer = geometry?.getBuffer('aDepthValue');
	if (geometry && depthBuffer) {
		geometry.getBuffer('aVertexPosition').update(vertices);
		depthBuffer.update(depths);
		geometry.getIndex().update(indices);
		return geometry;
	}
	return new PIXI.Geometry().addAttribute('aVertexPosition', vertices, 2).addAttribute('aTextureCoord', [0, 0, 0, 1, 1, 1, 1, 0], 2).addAttribute('aDepthValue', depths, 1).addIndex(indices);
}
