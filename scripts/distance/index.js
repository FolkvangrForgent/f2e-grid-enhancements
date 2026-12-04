// API.md describes how each grid measures.

import * as grids from '../documents/grid.js';
import * as volumes from '../documents/volume.js';
import * as gjk from '../geometry/gjk.js';

// Everything measured is a volume {x, y, elevation, width, height, depth, shape}: its size in grid spaces, as a token's (a
// TokenDocument is one); x, y and elevation are required, the rest optional. Without a width or height it has no footprint,
// and stands at its x and y alone; otherwise x and y are its top-left corner and it covers spaces as a token does. Without a
// depth it is flat, on its elevation's layer. With neither it is a point.
const hasFootprint = volume => volume.width > 0 || volume.height > 0;
const hasDepth = volume => volume.depth > 0;
const REQUIRED_FIELDS = ['x', 'y', 'elevation'];
// a string quoted, so "5" is told from 5
const describeValue = value => (typeof value === 'string' ? JSON.stringify(value) : String(value));

export function distance(grid, volumeA, volumeZ, discount) {
	// every bad field of both volumes, in one error
	const invalidFields = [];
	for (const [name, volume] of [
		['volumeA', volumeA],
		['volumeZ', volumeZ]
	]) {
		for (const field of REQUIRED_FIELDS) {
			if (!Number.isFinite(volume?.[field])) {
				invalidFields.push(`${name}.${field} (${describeValue(volume?.[field])})`);
			}
		}
	}
	if (invalidFields.length) {
		throw new TypeError(`distance: these must be finite numbers: ${invalidFields.join(', ')}`);
	}
	if (volumeA === volumeZ) {
		return 0;
	}
	let measured = Infinity;
	if (grid.isSquare) {
		measured = squareDistance(grid, volumeA, volumeZ, discount);
	} else if (grid.isHexagonal) {
		measured = hexDistance(grid, volumeA, volumeZ, discount);
	} else if (grid.isGridless) {
		measured = gridlessDistance(grid, volumeA, volumeZ, discount);
	}
	return Number.isFinite(measured) ? Math.max(0, measured) : Infinity;
}

// The elevation layers it spans on square and hex grids: a flat volume (no depth) is on its elevation's one layer.
const layerCount = (volume, grid) => (hasDepth(volume) ? Math.ceil(volumes.volumeDepth(grid, volume)) : 1);

function squareDistance(grid, objectA, objectZ, discount) {
	const [volumeA, volumeZ] = [objectA, objectZ].map(object => {
		const width = volumes.volumeWidth(grid, object);
		const height = volumes.volumeHeight(grid, object);
		const {i, j, k} = hasFootprint(object) ? volumes.volumeGridOffset(grid, object, {width, height}) : grid.getOffset(object);
		const [rows, columns] = hasFootprint(object) ? [Math.ceil(height), Math.ceil(width)] : [1, 1];
		return {
			iMin: i,
			iMax: i + rows - 1,
			jMin: j,
			jMax: j + columns - 1,
			kMin: k,
			kMax: k + layerCount(object, grid) - 1
		};
	});
	const iDelta = Math.max(0, volumeZ.iMin - volumeA.iMax, volumeA.iMin - volumeZ.iMax);
	const jDelta = Math.max(0, volumeZ.jMin - volumeA.jMax, volumeA.jMin - volumeZ.jMax);
	const kDelta = Math.max(0, volumeZ.kMin - volumeA.kMax, volumeA.kMin - volumeZ.kMax);
	const path = grids.gridSquareCachedPath(grid, iDelta, jDelta, kDelta);
	return discount ? discount(grid, path) : path.distance;
}

const hexVolumeCache = volumes.createVolumeCache();

function hexDistance(grid, objectA, objectZ, discount) {
	const [volumeA, volumeZ] = [objectA, objectZ].map(object => {
		if (hasFootprint(object)) {
			return hexVolumeCache(grid, object, () => {
				const {k} = volumes.volumeGridOffset(grid, object);
				const cubes = volumes.volumeFootprintOffsets(grid, object).map(offset => grid.offsetToCube(offset));
				const qValues = cubes.map(cube => cube.q);
				const qMin = Math.min(...qValues);
				const qMax = Math.max(...qValues);
				const rValues = cubes.map(cube => cube.r);
				const rMin = Math.min(...rValues);
				const rMax = Math.max(...rValues);
				const sValues = cubes.map(cube => cube.s);
				const sMin = Math.min(...sValues);
				const sMax = Math.max(...sValues);
				// convex when its cells fill the whole region its q, r and s ranges describe
				let cellsLeftOver = new Set(cubes.map(cube => `${cube.q},${cube.r}`)).size;
				for (let q = qMin; q <= qMax; q++) {
					for (let r = rMin; r <= rMax; r++) {
						const s = -q - r;
						if (s >= sMin && s <= sMax) {
							cellsLeftOver--;
						}
					}
				}
				return {
					qMin,
					qMax,
					rMin,
					rMax,
					sMin,
					sMax,
					kMin: k,
					kMax: k + layerCount(object, grid) - 1,
					cubes,
					convex: cellsLeftOver === 0
				};
			});
		}
		const cube = grid.getCube(object);
		return {
			qMin: cube.q,
			qMax: cube.q,
			rMin: cube.r,
			rMax: cube.r,
			sMin: cube.s,
			sMax: cube.s,
			kMin: cube.k,
			kMax: cube.k + layerCount(object, grid) - 1,
			cubes: [cube],
			convex: true
		};
	});
	const planarDeltaLowerBound = Math.max(
		0,
		volumeZ.qMin - volumeA.qMax,
		volumeA.qMin - volumeZ.qMax,
		volumeZ.rMin - volumeA.rMax,
		volumeA.rMin - volumeZ.rMax,
		volumeZ.sMin - volumeA.sMax,
		volumeA.sMin - volumeZ.sMax
	);
	let planarDelta;
	if (volumeA.convex && volumeZ.convex) {
		planarDelta = planarDeltaLowerBound;
	} else {
		planarDelta = Infinity;
		planarSearch: for (const cubeA of volumeA.cubes) {
			for (const cubeZ of volumeZ.cubes) {
				const planarDeltaCandidate = Math.max(Math.abs(cubeA.q - cubeZ.q), Math.abs(cubeA.r - cubeZ.r), Math.abs(cubeA.s - cubeZ.s));
				if (planarDeltaCandidate < planarDelta) {
					planarDelta = planarDeltaCandidate;
					if (planarDelta <= planarDeltaLowerBound) {
						break planarSearch;
					}
				}
			}
		}
	}
	const kDelta = Math.max(0, volumeZ.kMin - volumeA.kMax, volumeA.kMin - volumeZ.kMax);
	const path = grids.gridHexCachedPath(grid, planarDelta, kDelta);
	return discount ? discount(grid, path) : path.distance;
}

const gridlessVolumeCache = volumes.createVolumeCache();

function gridlessDistance(grid, objectA, objectZ, discount) {
	const unitsPerPixel = 1 / grids.gridUnitPixels(grid);
	const [volumeA, volumeZ] = [objectA, objectZ].map(object => {
		const halfDepthInSpaces = hasDepth(object) ? volumes.volumeDepth(grid, object) / 2 : 0;
		if (hasFootprint(object)) {
			return gridlessVolumeCache(grid, object, () => {
				const origin = grid.getTopLeftPoint({
					x: object.x,
					y: object.y,
					elevation: object.elevation
				});
				const halfWidthInSpaces = volumes.volumeWidth(grid, object) / 2;
				const halfHeightInSpaces = volumes.volumeHeight(grid, object) / 2;
				let shape = 'box';
				if (volumes.volumeIsEllipseShape(grid, object)) {
					if (halfWidthInSpaces === halfHeightInSpaces && halfHeightInSpaces === halfDepthInSpaces) {
						shape = 'sphere';
					} else {
						shape = 'ellipsoid';
					}
				}
				return {
					x: (origin.x + halfWidthInSpaces * grid.size) * unitsPerPixel,
					y: (origin.y + halfHeightInSpaces * grid.size) * unitsPerPixel,
					z: origin.elevation + halfDepthInSpaces * grid.distance,
					xRadius: halfWidthInSpaces * grid.distance,
					yRadius: halfHeightInSpaces * grid.distance,
					zRadius: halfDepthInSpaces * grid.distance,
					shape
				};
			});
		}
		return {
			x: object.x * unitsPerPixel,
			y: object.y * unitsPerPixel,
			z: object.elevation + halfDepthInSpaces * grid.distance,
			xRadius: 0,
			yRadius: 0,
			zRadius: halfDepthInSpaces * grid.distance,
			shape: 'box'
		};
	});
	const gap = gridlessGap(grid, volumeA, volumeZ);
	const path = grids.gridGridlessCachedPath(grid, gap.x, gap.y, gap.z);
	return discount ? discount(grid, path) : path.distance;
}

const NO_GAP = Object.freeze({x: 0, y: 0, z: 0});

// A vector in grid units across the gap.
function gridlessGap(grid, volumeA, volumeZ) {
	if (volumeA.x === volumeZ.x && volumeA.y === volumeZ.y && volumeA.z === volumeZ.z) {
		return NO_GAP;
	}
	if (volumeA.shape === 'ellipsoid' || volumeZ.shape === 'ellipsoid') {
		const signatureA = `${volumeA.x}|${volumeA.y}|${volumeA.z}|${volumeA.xRadius}|${volumeA.yRadius}|${volumeA.zRadius}|${volumeA.shape}`;
		const signatureZ = `${volumeZ.x}|${volumeZ.y}|${volumeZ.z}|${volumeZ.xRadius}|${volumeZ.yRadius}|${volumeZ.zRadius}|${volumeZ.shape}`;
		const pairKey = signatureA < signatureZ ? `${signatureA}#${signatureZ}` : `${signatureZ}#${signatureA}`;
		return grids.gridCachedPath(grid, pairKey, () => gjk.convexVolumeGap(volumeA, volumeZ));
	}
	if (volumeA.shape === 'box' && volumeZ.shape === 'box') {
		return {
			x: Math.max(0, Math.abs(volumeA.x - volumeZ.x) - volumeA.xRadius - volumeZ.xRadius),
			y: Math.max(0, Math.abs(volumeA.y - volumeZ.y) - volumeA.yRadius - volumeZ.yRadius),
			z: Math.max(0, Math.abs(volumeA.z - volumeZ.z) - volumeA.zRadius - volumeZ.zRadius)
		};
	}
	if (volumeA.shape === 'sphere' && volumeZ.shape === 'sphere') {
		return shortenedBy({x: volumeZ.x - volumeA.x, y: volumeZ.y - volumeA.y, z: volumeZ.z - volumeA.z}, volumeA.xRadius + volumeZ.xRadius);
	}
	if (volumeA.shape === 'sphere' && volumeZ.shape === 'box') {
		return sphereBoxGap(volumeA, volumeZ);
	}
	if (volumeA.shape === 'box' && volumeZ.shape === 'sphere') {
		return sphereBoxGap(volumeZ, volumeA);
	}
}

// From the box's nearest point to the centre, less the radius.
function sphereBoxGap(sphere, box) {
	const nearest = {
		x: Math.max(0, Math.abs(sphere.x - box.x) - box.xRadius),
		y: Math.max(0, Math.abs(sphere.y - box.y) - box.yRadius),
		z: Math.max(0, Math.abs(sphere.z - box.z) - box.zRadius)
	};
	return shortenedBy(nearest, sphere.xRadius);
}

// No gap if it is no longer than that.
function shortenedBy(vector, amount) {
	const length = Math.hypot(vector.x, vector.y, vector.z);
	if (length <= amount) {
		return NO_GAP;
	}
	const scale = (length - amount) / length;
	return {x: vector.x * scale, y: vector.y * scale, z: vector.z * scale};
}
