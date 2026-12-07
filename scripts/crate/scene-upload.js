// Encodes a scene's static part (walls, regions, their roofs, barriers and surfaces) and its tokens and uploads them to the
// scene store; the layouts are what wasm/src/ffi/scene.rs reads.

import * as constants from '../constants.js';
import * as barrierDocuments from '../documents/barriers.js';
import * as grids from '../documents/grid.js';
import * as restrictions from '../documents/restrictions.js';
import * as tokenDocuments from '../documents/token.js';
import * as walls from '../documents/wall.js';
import * as clippers from '../geometry/clipper.js';
import * as edgeGeometry from '../geometry/edges.js';
import * as buffers from './buffers.js';
import * as loaders from './loader.js';

// A wall's mask is the type bits it restricts, so a sight ray skips move-only subtrees; region sides and faces are reported
// whatever they block, so they get a bit each: 5-7, after the five type bits, so a mask fits the crate's u8. As in wasm/src/scene/mod.rs.
const REGION_SIDE_MASK = 1 << 5;
const REGION_FACE_MASK = 1 << 6;
const REGION_SLOPE_MASK = 1 << 7;

const KIND_WALL = 0;
const KIND_REGION_SIDE = 1;
const KIND_REGION_FACE = 2;

// So a ray only touching a box is not lost to rounding.
const BOX_PADDING = 1e-3;
// Runs, so a detailed outline does not flood the tree.
const REGION_SIDE_EDGES_PER_PRIMITIVE = 8;
const BARRIER_DIRECTION_CODES = {both: 0, in: 1, out: 2};

// A document only on deleted levels counts like one on none.
const levelIndexesOf = (document, levelIndexById) => {
	if (!document.levels?.size) {
		return constants.EMPTY_ARRAY;
	}
	const levelIndexes = [];
	for (const levelId of document.levels) {
		const levelIndex = levelIndexById.get(levelId);
		if (levelIndex !== undefined) {
			levelIndexes.push(levelIndex);
		}
	}
	return levelIndexes.length ? levelIndexes : constants.EMPTY_ARRAY;
};

function documentId(index, document) {
	let id = index.documentIds.get(document);
	if (id === undefined) {
		id = index.documents.length;
		index.documents.push(document);
		index.documentIds.set(document, id);
	}
	return id;
}

// minX, minY, minZ, maxX, maxY, maxZ, padded
function pushBox(encoder, minX, minY, minZ, maxX, maxY, maxZ) {
	encoder.push(minX - BOX_PADDING, minY - BOX_PADDING, minZ - BOX_PADDING, maxX + BOX_PADDING, maxY + BOX_PADDING, maxZ + BOX_PADDING);
}

// As core places them (Scene#updateSurfaces). types is a bit mask.
function regionSurfaces(region) {
	const DefineSurface = foundry.data.regionBehaviors.DefineSurfaceRegionBehaviorType;
	const surfaces = [];
	if (!region.active) {
		return surfaces;
	}
	for (const behavior of region.behaviors) {
		if (behavior.disabled || !(behavior.system instanceof DefineSurface)) {
			continue;
		}
		const types = restrictions.maskOfTypes(CONST.EDGE_RESTRICTION_TYPES.filter(type => behavior.system[type]));
		if (!types) {
			continue;
		}
		const {placement} = behavior.system;
		for (const elevation of barrierDocuments.placedElevations(region, placement !== 'top', placement !== 'bottom')) {
			surfaces.push({behavior, elevation, types});
		}
	}
	return surfaces;
}

// The layout must match wasm/src/ffi/scene.rs upload_static. Tiles are not indexed: a blocking tile needs walls or a region with a
// barrier.
export function uploadStatic(scene, index) {
	// core sets up edges only for the viewed scene; a scene never viewed would otherwise have no walls
	scene.initializeEdges();
	index.documents.length = 0;
	index.documentIds.clear();
	index.levels = Array.from(scene.levels, level => ({id: level.id, bottom: level.elevation.bottom, top: level.elevation.top, document: level}));
	index.levelIndexById = new Map(index.levels.map((level, levelIndex) => [level.id, levelIndex]));
	index.pixelsPerUnit = grids.gridUnitPixels(scene.grid);
	index.doorPrimitiveByWall = new Map();
	const upload = {
		index,
		roofs: new buffers.Encoder(),
		roofCount: 0,
		barriers: new buffers.Encoder(),
		barrierCount: 0,
		primitives: new buffers.Encoder(),
		primitiveCount: 0,
		volumes: new buffers.Encoder(),
		volumeCount: 0,
		areas: new buffers.Encoder(),
		areaCount: 0
	};
	for (const wall of scene.walls) {
		addWall(upload, wall);
	}
	for (const region of scene.regions) {
		addRegion(upload, region);
	}
	const parts = [
		index.pixelsPerUnit,
		index.levels.length,
		upload.roofCount,
		upload.roofs,
		upload.barrierCount,
		upload.barriers,
		upload.primitiveCount,
		upload.primitives,
		upload.volumeCount,
		upload.volumes,
		upload.areaCount,
		upload.areas
	];
	loaders.callWasm(exports => {
		buffers.writeInputParts(exports, parts);
		loaders.assertUploadRead(exports.scene_upload_static(index.slot), 'static scene');
	});
	index.staticDocumentCount = index.documents.length;
}

function addWall(upload, wall) {
	const {index} = upload;
	const edge = wall.edge;
	if (!edge) {
		return;
	}
	// Senses from the document: an open door's edge has none, and the store keeps what a closed door does (setDoorState sets its
	// state in place). The edge gives the direction and thresholds (pixels), which a door's state does not change.
	const senses = CONST.EDGE_RESTRICTION_TYPES.map(type => wall[type] ?? CONST.EDGE_SENSE_TYPES.NONE);
	const restrictedTypes = senses.reduce((mask, sense, typeIndex) => (sense ? mask | (1 << typeIndex) : mask), 0);
	if (!restrictedTypes) {
		return;
	}
	const limitedTypes = senses.reduce((mask, sense, typeIndex) => (sense === CONST.EDGE_SENSE_TYPES.LIMITED ? mask | (1 << typeIndex) : mask), 0);
	const ownTop = walls.wallElevationOverride(wall, 'top');
	const ownBottom = walls.wallElevationOverride(wall, 'bottom');
	const levelIndexes = levelIndexesOf(wall, index.levelIndexById);
	const allElevationRanges = levelIndexes.length
		? levelIndexes.map(levelIndex => ({levelIndex, ...walls.wallElevationRange(ownBottom, ownTop, index.levels[levelIndex].document)}))
		: [{levelIndex: -1, ...walls.wallElevationRange(ownBottom, ownTop, null)}];
	// an override past the level's other end stands nowhere
	const elevationRanges = allElevationRanges.filter(range => range.top > range.bottom);
	if (!elevationRanges.length) {
		return;
	}
	const {a, b} = edge;
	const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
	if (wall.isDoor) {
		index.doorPrimitiveByWall.set(wall, upload.primitiveCount);
	}
	const {primitives} = upload;
	primitives.push(KIND_WALL, restrictedTypes);
	let lowestBottom = Infinity;
	let highestTop = -Infinity;
	for (const range of elevationRanges) {
		lowestBottom = Math.min(lowestBottom, range.bottom);
		highestTop = Math.max(highestTop, range.top);
	}
	pushBox(primitives, Math.min(a.x, b.x), Math.min(a.y, b.y), lowestBottom, Math.max(a.x, b.x), Math.max(a.y, b.y), highestTop);
	primitives.push(documentId(index, wall), wall.isDoor ? 1 : 0, wall.isOpen ? 1 : 0, ...senses, limitedTypes);
	primitives.list(levelIndexes);
	primitives.push(elevationRanges.length);
	for (const range of elevationRanges) {
		primitives.push(range.levelIndex, range.bottom, range.top);
	}
	primitives.push(a.x, a.y, b.x, b.y, (a.y - b.y) / length, (b.x - a.x) / length, edge.direction ?? 0);
	primitives.push(...CONST.EDGE_RESTRICTION_TYPES.map(type => edge.threshold?.[type] || 0), edge.threshold?.attenuation ? 1 : 0);
	upload.primitiveCount++;
}

function addRoof(upload, roofedTop) {
	const {roofs} = upload;
	roofs.push(roofedTop.isLowest ? 1 : 0, roofedTop.floor ?? -Infinity, roofedTop.planes.length);
	for (const plane of roofedTop.planes) {
		roofs.push(plane.a, plane.b, plane.c);
	}
	roofs.push(roofedTop.pieces.length);
	for (const piece of roofedTop.pieces) {
		const {minX, minY, maxX, maxY} = piece.bounds;
		roofs.push(piece.plane.a, piece.plane.b, piece.plane.c, minX, minY, maxX, maxY);
		roofs.list(piece.edges);
		roofs.paths(piece.paths);
	}
	return upload.roofCount++;
}

function addBarriers(upload, barriers) {
	return barriers.map(barrier => {
		upload.barriers.push(
			documentId(upload.index, barrier.behavior),
			...CONST.EDGE_RESTRICTION_TYPES.map(type => barrier.senses[type] ?? 0),
			...CONST.EDGE_RESTRICTION_TYPES.map(type => barrier.thresholds[type] || 0)
		);
		upload.barriers.push(barrier.attenuation ? 1 : 0, BARRIER_DIRECTION_CODES[barrier.direction] ?? 0);
		return upload.barrierCount++;
	});
}

// Its inside, its sides in runs of edges, and its bottom and top faces (a face per piece of a roofed top).
function addRegion(upload, region) {
	const {index, primitives} = upload;
	const bottom = region.elevation.bottom ?? -Infinity;
	const top = region.elevation.top ?? Infinity;
	const topInclusive = region.elevation.topInclusive ? 1 : 0;
	const levelIndexes = levelIndexesOf(region, index.levelIndexById);
	// as a surface blocking nothing (regionSurfaces), a barrier restricting nothing is neither a barrier nor a floor; its
	// occlusion, exposure and culling still reach core (region/barrier/core-surfaces.js)
	const barriers = barrierDocuments.regionBarriers(region, index.pixelsPerUnit).filter(barrier => Object.values(barrier.senses).some(Boolean));
	const barrierIndices = addBarriers(upload, barriers);
	const roof = barrierDocuments.regionRoof(region);
	const sideBarrierIndices = top > bottom ? barrierIndices.filter((_, position) => barrierDocuments.blocksAtSides(region, barriers[position], roof)) : constants.EMPTY_ARRAY;
	const minX = region.bounds.x;
	const minY = region.bounds.y;
	const maxX = minX + region.bounds.width;
	const maxY = minY + region.bounds.height;
	const outlineEdges = edgeGeometry
		.regionOutlines(region)
		.map(({points, isHole}) => edgeGeometry.polygonToEdges(points, isHole))
		.filter(Boolean);
	const roofedTop = barrierDocuments.regionRoofFaces(region, roof);
	const roofIndex = roofedTop ? addRoof(upload, roofedTop) : -1;
	const regionEdges = Float64Array.from(outlineEdges.flatMap(edges => Array.from(edges)));
	const documentNumber = documentId(index, region);

	if (top > bottom) {
		upload.volumes.push(documentNumber);
		pushBox(upload.volumes, minX, minY, bottom, maxX, maxY, top);
		upload.volumes.push(bottom, top, topInclusive);
		upload.volumes.list(levelIndexes);
		upload.volumes.push(roofIndex);
		upload.volumes.list(regionEdges);
		upload.volumeCount++;
	}

	const numbersPerSideRun = REGION_SIDE_EDGES_PER_PRIMITIVE * edgeGeometry.EDGE_STRIDE;
	for (const edges of outlineEdges) {
		for (let offset = 0; offset < edges.length; offset += numbersPerSideRun) {
			const run = edges.subarray(offset, offset + numbersPerSideRun);
			const [runMinX, runMinY, runMaxX, runMaxY] = edgeGeometry.boundsOfEdges(run);
			primitives.push(KIND_REGION_SIDE, REGION_SIDE_MASK);
			pushBox(primitives, runMinX, runMinY, bottom, runMaxX, runMaxY, top);
			primitives.push(documentNumber, bottom, top, topInclusive);
			primitives.list(levelIndexes);
			primitives.list(sideBarrierIndices);
			primitives.push(roofIndex);
			primitives.list(run);
			upload.primitiveCount++;
		}
	}

	// a roof rises from the bottom, so it can top a region with no top
	const surfaces = regionSurfaces(region);
	const isTopShown = barrierDocuments.regionTopShown(region);
	const topFaceElevation = roofedTop && !Number.isFinite(top) ? Math.max(...roofedTop.pieces.map(piece => piece.high)) : region.elevation.top;
	let isFloorCandidate = false;
	for (const elevation of new Set([topFaceElevation, region.elevation.bottom])) {
		if (!Number.isFinite(elevation)) {
			continue;
		}
		const faceSurfaces = surfaces.filter(surface => surface.elevation === elevation);
		// a flat region's one face takes every placement, as core's surfaces do
		const faceBarrierIndices = barrierIndices.filter((_, position) => {
			const barrier = barriers[position];
			return bottom === top ? barrier.bottom || barrier.top : elevation === bottom ? barrier.bottom : barrier.top;
		});
		if (faceSurfaces.length || faceBarrierIndices.length) {
			isFloorCandidate = true;
		}
		// a flat region's one face is its top; a roofed top is a face per roof piece, each a plane with its own outline
		const isTop = elevation === topFaceElevation;
		const pushFace = (mask, box, plane, isShown, isConvexSolid, edges, paths) => {
			primitives.push(KIND_REGION_FACE, mask);
			pushBox(primitives, ...box);
			primitives.push(documentNumber, elevation, isTop ? 1 : 0, bottom, top, topInclusive);
			primitives.list(levelIndexes);
			primitives.push(faceSurfaces.length);
			for (const surface of faceSurfaces) {
				primitives.push(surface.types, documentId(index, surface.behavior));
			}
			primitives.list(faceBarrierIndices);
			primitives.push(plane ? 1 : 0, plane?.a ?? 0, plane?.b ?? 0, plane?.c ?? 0, isShown ? 1 : 0, isConvexSolid ? 1 : 0);
			primitives.list(edges);
			primitives.paths(paths);
			upload.primitiveCount++;
		};
		if (isTop && roofedTop) {
			for (const piece of roofedTop.pieces) {
				const pieceEdges = Float64Array.from(piece.paths.flatMap(path => Array.from(edgeGeometry.polygonToEdges(path, clippers.signedArea(path) < 0) ?? [])));
				const [pieceMinX, pieceMinY, pieceMaxX, pieceMaxY] = edgeGeometry.boundsOfEdges(pieceEdges);
				pushFace(REGION_SLOPE_MASK, [pieceMinX, pieceMinY, piece.low, pieceMaxX, pieceMaxY, piece.high], piece.plane, isTopShown, roofedTop.isConvexSolid, pieceEdges, piece.paths);
			}
			continue;
		}
		pushFace(REGION_FACE_MASK, [minX, minY, elevation, maxX, maxY, elevation], null, !isTop || isTopShown, false, regionEdges, constants.EMPTY_ARRAY);
	}
	// its area (its outlines united even-odd) for the floor lighting's flat floors
	if (isFloorCandidate) {
		upload.areas.push(documentNumber);
		upload.areas.paths(
			clippers.union(
				edgeGeometry.regionOutlines(region).map(outline => outline.points),
				true
			)
		);
		upload.areaCount++;
	}
}

// Prisms from bottom to top, or ellipsoids. The layout must match wasm/src/ffi/scene.rs upload_tokens.
export function uploadTokens(scene, index) {
	index.documents.length = index.staticDocumentCount;
	for (const [document, id] of index.documentIds) {
		if (id >= index.staticDocumentCount) {
			index.documentIds.delete(document);
		}
	}
	const tokens = new buffers.Encoder();
	let tokenCount = 0;
	for (const token of scene.tokens) {
		// where its move ends, even while it animates (the index is uploaded once per change, not per frame)
		const settled = tokenDocuments.settledToken(token);
		const bottom = tokenDocuments.tokenBottom(settled);
		const top = tokenDocuments.tokenTop(settled);
		if (!(top > bottom)) {
			continue;
		}
		const footprint = tokenDocuments.tokenShapeData(settled);
		const header = [documentId(index, token), index.levelIndexById.get(settled.level) ?? -1];
		if (footprint.type === 'ellipse') {
			const {x: centerX, y: centerY, radiusX, radiusY} = footprint;
			if (!(radiusX > 0) || !(radiusY > 0)) {
				continue;
			}
			const radiusZ = (top - bottom) / 2;
			tokens.push(...header);
			pushBox(tokens, centerX - radiusX, centerY - radiusY, bottom, centerX + radiusX, centerY + radiusY, top);
			tokens.push(bottom, top, 1, centerX, centerY, bottom + radiusZ, radiusX, radiusY, radiusZ);
		} else {
			let points = footprint.points;
			if (footprint.type === 'rectangle') {
				const {x, y, width, height} = footprint;
				points = [x, y, x + width, y, x + width, y + height, x, y + height];
			}
			const edges = edgeGeometry.polygonToEdges(points);
			if (!edges) {
				continue;
			}
			const [minX, minY, maxX, maxY] = edgeGeometry.boundsOfEdges(edges);
			tokens.push(...header);
			pushBox(tokens, minX, minY, bottom, maxX, maxY, top);
			tokens.push(bottom, top, 0);
			tokens.list(edges);
		}
		tokenCount++;
	}
	loaders.callWasm(exports => {
		buffers.writeInputParts(exports, [tokenCount, tokens]);
		loaders.assertUploadRead(exports.scene_upload_tokens(index.slot), 'token');
	});
}
