// Meshing a source shape with holes and islands, as core's PolygonMesher meshes a plain outline.

import * as patches from '../../foundry/patch.js';
import * as clippers from '../../geometry/clipper.js';
import * as polygonHoles from './polygon-holes.js';

// The mesher only receives the contour, so the shape is handed over for the duration of the source's _updateGeometry.
export function meshSourcesWithHolesAndIslands() {
	let shapeBeingMeshed = null;
	for (const path of ['PointLightSource', 'PointDarknessSource', 'PointVisionSource']) {
		patches.add(`foundry.canvas.sources.${path}.prototype._updateGeometry`, (wrapped, source, ...args) => {
			const shape = source._visualShape ?? source.shape;
			if (shapeBeingMeshed || (!shape?.holes?.length && !shape?.islands?.length)) {
				return wrapped(...args);
			}
			shapeBeingMeshed = shape;
			try {
				return wrapped(...args);
			} finally {
				shapeBeingMeshed = null;
			}
		});
	}
	patches.add('foundry.canvas.geometry.PolygonMesher.prototype.triangulate', (wrapped, mesher, geometry) => {
		// the interleaved layout is another attribute format, not built here
		if (!shapeBeingMeshed || mesher.options.interleaved) {
			return wrapped(geometry);
		}
		return triangulateWithHoles(mesher, geometry, shapeBeingMeshed) ?? wrapped(geometry);
	});
}

// As PolygonMesher does, the outline is offset
// inwards in passes of at most 3px, the depth running from depthOuter on the outline to depthInner inside (the soft edge); every
// pass offsets the whole shape, so holes get a soft edge too, and each face (a band between two passes, or the inside) is
// triangulated with its holes. Null when it cannot be built (core's then meshes the plain outline).
const MAX_PIXELS_PER_PASS = 3;
const MAX_16_BIT_INDEX = 65535;
// ClipperLib's fast range (its loRange, 47,453,132), with room for the offset's miters: past it every operation runs on its
// BigInteger arithmetic, many times slower. Core's mesher scales by 1e9, which puts any scene there.
const CLIPPER_FAST_RANGE = 4.5e7;
function triangulateWithHoles(mesher, geometry, shape) {
	const {x: centerX, y: centerY, radius, normalize, offset, depthOuter, depthInner, miterLimit} = mesher.options;
	const farthest = polygonHoles.shapePaths(shape, 1).reduce((most, path) => path.reduce((pathMost, value) => Math.max(pathMost, Math.abs(value)), most), 0);
	const scale = Math.min(mesher.options.scale, Math.floor(CLIPPER_FAST_RANGE / (farthest + Math.abs(offset) * (miterLimit || 2) + 1)));
	const passCount = Math.ceil(Math.abs(offset) / MAX_PIXELS_PER_PASS);
	// outlines and islands with the main outline's orientation, holes the other: ClipperOffset reads "inwards" from them
	const outlineWinding = Math.sign(clippers.signedArea(shape.points)) || 1;
	const pathsByPass = [polygonHoles.shapePaths(shape, outlineWinding).map(path => clippers.toClipperPath(path, scale))];
	const offsetPerPass = passCount ? Math.round((offset * scale) / passCount) : 0;
	for (let pass = 1; pass <= passCount; pass++) {
		const offsetter = new ClipperLib.ClipperOffset(miterLimit);
		offsetter.AddPaths(pathsByPass[pass - 1], ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
		const offsetPaths = new ClipperLib.Paths();
		offsetter.Execute(offsetPaths, offsetPerPass);
		if (!offsetPaths.length) {
			break;
		}
		pathsByPass.push(offsetPaths);
	}
	const passDepth = pass => (pass === 0 ? (offset === 0 ? 1 : depthOuter) : depthOuter + (depthInner - depthOuter) * (pass / passCount));
	const vertexKey = point => `${point.X},${point.Y}`;
	const depthByVertex = pathsByPass.map((paths, pass) => {
		const depths = new Map();
		for (const path of paths) {
			for (const point of path) {
				depths.set(vertexKey(point), passDepth(pass));
			}
		}
		return depths;
	});
	const vertices = [];
	const depths = [];
	const indices = [];
	const addFace = (pass, ring, holeRings) => {
		const earcutData = [];
		const holeStarts = [];
		const addRing = path => {
			for (const point of path) {
				const key = vertexKey(point);
				earcutData.push(point.X, point.Y, depthByVertex[pass].get(key) ?? depthByVertex[pass + 1]?.get(key) ?? passDepth(pass));
			}
		};
		addRing(ring);
		for (const holeRing of holeRings) {
			holeStarts.push(earcutData.length / 3);
			addRing(holeRing);
		}
		const firstVertex = depths.length;
		for (let index = 0; index < earcutData.length; index += 3) {
			const pixelX = earcutData[index] / scale;
			const pixelY = earcutData[index + 1] / scale;
			vertices.push(normalize ? (pixelX - centerX) / radius : pixelX, normalize ? (pixelY - centerY) / radius : pixelY);
			depths.push(earcutData[index + 2]);
		}
		for (const vertex of PIXI.utils.earcut(earcutData, holeStarts.length ? holeStarts : null, 3)) {
			indices.push(firstVertex + vertex);
		}
	};
	for (let pass = 0; pass < pathsByPass.length; pass++) {
		const innerPaths = pathsByPass[pass + 1];
		const clipper = new ClipperLib.Clipper();
		// holes touching their outline become notches: earcut cannot triangulate touching holes
		clipper.StrictlySimple = true;
		clipper.AddPaths(pathsByPass[pass], ClipperLib.PolyType.ptSubject, true);
		if (innerPaths) {
			clipper.AddPaths(innerPaths, ClipperLib.PolyType.ptClip, true);
		}
		const tree = new ClipperLib.PolyTree();
		const fill = ClipperLib.PolyFillType.pftEvenOdd;
		clipper.Execute(innerPaths ? ClipperLib.ClipType.ctDifference : ClipperLib.ClipType.ctUnion, tree, fill, fill);
		for (const {contour, holes} of clippers.outlinesWithTheirHoles(tree.Childs())) {
			addFace(pass, contour, holes);
		}
	}
	// core's index buffer is 16-bit
	if (!indices.length || depths.length > MAX_16_BIT_INDEX) {
		return null;
	}
	if (geometry) {
		geometry.getBuffer('aVertexPosition').update(new Float32Array(vertices));
		geometry.getIndex().update(new Uint16Array(indices));
		geometry.getBuffer('aDepthValue').update(new Float32Array(depths));
		return geometry;
	}
	return new PIXI.Geometry().addAttribute('aVertexPosition', vertices, 2).addAttribute('aTextureCoord', [0, 0, 1, 0, 1, 1, 0, 1], 2).addAttribute('aDepthValue', depths, 1).addIndex(indices);
}
