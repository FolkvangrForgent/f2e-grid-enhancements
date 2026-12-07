// Written as wasm/src/exposure.rs reads it.

import * as clippers from '../geometry/clipper.js';
import * as buffers from './buffers.js';
import * as loaders from './loader.js';

// A region's polygon tree is made anew when its shapes change, so its encoded paths are kept with it.
const encodedTreePaths = new WeakMap();

function treePaths(polygonTree) {
	let encoded = encodedTreePaths.get(polygonTree);
	if (!encoded) {
		const values = [];
		let pathCount = 0;
		for (const node of polygonTree) {
			values.push(node.points.length / 2, ...node.points);
			pathCount++;
		}
		encodedTreePaths.set(polygonTree, (encoded = {pathCount, values: Float64Array.from(values)}));
	}
	return encoded;
}

function pathListParts(encodedPathLists) {
	let pathCount = 0;
	for (const encoded of encodedPathLists) {
		pathCount += encoded.pathCount;
	}
	return [pathCount, ...encodedPathLists.map(encoded => encoded.values)];
}

// As core's compute: surfaces above the polygon's level that are not at infinity nor occluded on screen, each less the occluded
// surfaces at or below it that overlap it.
function surfacesParts(polygon) {
	const occludedSurfaces = polygon.scene.isView ? canvas.masks.occlusion.occludedSurfaces : null;
	const levelBase = polygon.level.elevation.base;
	const surfaces = polygon.scene
		.getSurfaces({type: polygon.config.type, level: polygon.level.id, exposure: true})
		.filter(surface => surface.elevation > levelBase && surface.elevation !== Infinity && !occludedSurfaces?.has(surface));
	const parts = [surfaces.length];
	for (const surface of surfaces) {
		const polygonTree = surface.region.polygonTree;
		const occluders = [];
		for (const occluded of occludedSurfaces ?? []) {
			if (occluded.elevation > surface.elevation || occluded.region.polygonTree === polygonTree || !occluded.region.bounds.intersects(polygonTree.bounds)) {
				continue;
			}
			occluders.push(treePaths(occluded.region.polygonTree));
		}
		parts.push(surface.elevation, ...pathListParts([treePaths(polygonTree)]), ...pathListParts(occluders));
	}
	return parts;
}

function boundaryShapesParts(config) {
	const parts = [config.boundaryShapes.length];
	for (const shape of config.boundaryShapes) {
		const {points} = shape instanceof PIXI.Polygon ? shape : shape.toPolygon({density: config.density});
		parts.push(points.length / 2, points);
	}
	return parts;
}

// The crate's pieces (each an outline then its holes) as core's PolygonTree: an outline inside another piece's hole goes under
// that hole, and paths are Clipper points the way Clipper winds them (outlines positive).
function polygonTreeFromPieces(output) {
	const pieces = [];
	let readOffset = 0;
	const readClipperPath = isOutline => {
		const pointCount = output[readOffset++];
		const path = clippers.toClipperPath(output.subarray(readOffset, readOffset + pointCount * 2));
		readOffset += pointCount * 2;
		if (ClipperLib.Clipper.Orientation(path) !== isOutline) {
			path.reverse();
		}
		return path;
	};
	const pieceCount = output[readOffset++];
	for (let piece = 0; piece < pieceCount; piece++) {
		const pathCount = output[readOffset++];
		const outline = {path: readClipperPath(true), children: []};
		outline.children = Array.from({length: pathCount - 1}, () => ({path: readClipperPath(false), children: []}));
		outline.area = Math.abs(ClipperLib.Clipper.Area(outline.path));
		pieces.push(outline);
	}
	if (!pieces.length) {
		return null;
	}
	pieces.sort((first, second) => second.area - first.area);
	const placedHoles = [];
	const topLevel = [];
	for (const piece of pieces) {
		const [firstPoint] = piece.path;
		const container = placedHoles.filter(hole => ClipperLib.Clipper.PointInPolygon(firstPoint, hole.path) === 1).sort((first, second) => first.area - second.area)[0];
		(container ? container.children : topLevel).push(piece);
		for (const hole of piece.children) {
			hole.area = Math.abs(ClipperLib.Clipper.Area(hole.path));
			placedHoles.push(hole);
		}
	}
	const asClipperNode = node => ({Contour: () => node.path, Childs: () => node.children.map(asClipperNode)});
	return foundry.data.PolygonTree.fromClipperPolyTree({Childs: () => topLevel.map(asClipperNode)});
}

export function surfaceExposure(polygon, options = {}) {
	const threshold = options.threshold ?? 0;
	if (!polygon.points.length || !(threshold > 0)) {
		return null;
	}
	const {origin, config} = polygon;
	const parts = [origin.x, origin.y, origin.elevation, threshold, polygon.points.length / 2, polygon.points, ...boundaryShapesParts(config), ...surfacesParts(polygon)];
	return loaders.callWasm(exports => {
		buffers.writeInputParts(exports, parts);
		return polygonTreeFromPieces(buffers.readOutput(exports, exports.surface_exposure()));
	});
}
