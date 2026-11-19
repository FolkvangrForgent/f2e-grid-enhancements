// API.md describes how each grid measures.

import {gridCachedPath, gridGridlessCachedPath, gridHexCachedPath, gridSquareCachedPath, gridUnitPixels} from '../documents/grid.js';
import {asTokenDocument, tokenCached, tokenDepth, tokenFootprintOffsets, tokenHeight, tokenIsEllipseShape, tokenWidth} from '../documents/token.js';
import {convexVolumeGap} from '../geometry/gjk.js';

const isTokenDocument = object => object.documentName === 'Token';

const DECIMAL_PLACES_SCALE = 1e8;

export function distance(grid, tokenOrPointA, tokenOrPointZ, discount) {
	const objectA = asTokenDocument(tokenOrPointA);
	const objectZ = asTokenDocument(tokenOrPointZ);
	if (objectA === objectZ) return 0;
	let measured = Infinity;
	if (grid.isSquare) {
		measured = squareDistance(grid, objectA, objectZ, discount);
	} else if (grid.isHexagonal) {
		measured = hexDistance(grid, objectA, objectZ, discount);
	} else if (grid.isGridless) {
		measured = gridlessDistance(grid, objectA, objectZ, discount);
	}
	return Number.isFinite(measured) ? Math.max(0, Math.round(measured * DECIMAL_PLACES_SCALE) / DECIMAL_PLACES_SCALE) : Infinity;
}

function squareDistance(grid, objectA, objectZ, discount) {
	const [volumeA, volumeZ] = [objectA, objectZ].map(object => {
		if (isTokenDocument(object)) {
			const {i, j, k} = object._positionToGridOffset({width: tokenWidth(object), height: tokenHeight(object)});
			return {
				iMin: i,
				iMax: i + Math.ceil(tokenHeight(object)) - 1,
				jMin: j,
				jMax: j + Math.ceil(tokenWidth(object)) - 1,
				kMin: k,
				kMax: k + Math.ceil(tokenDepth(object)) - 1
			};
		} else {
			const {i, j, k} = grid.getOffset(object);
			return {
				iMin: i,
				iMax: i,
				jMin: j,
				jMax: j,
				kMin: k,
				kMax: k
			};
		}
	});
	const iDelta = Math.max(0, volumeZ.iMin - volumeA.iMax, volumeA.iMin - volumeZ.iMax);
	const jDelta = Math.max(0, volumeZ.jMin - volumeA.jMax, volumeA.jMin - volumeZ.jMax);
	const kDelta = Math.max(0, volumeZ.kMin - volumeA.kMax, volumeA.kMin - volumeZ.kMax);
	const path = gridSquareCachedPath(grid, iDelta, jDelta, kDelta);
	return discount ? discount(grid, path) : path.distance;
}

function hexDistance(grid, objectA, objectZ, discount) {
	const [volumeA, volumeZ] = [objectA, objectZ].map(object => {
		if (isTokenDocument(object)) {
			return tokenCached(
				object,
				'hexVolume',
				() => {
					const {k} = object._positionToGridOffset();
					const cubes = tokenFootprintOffsets(object).map(offset => grid.offsetToCube(offset));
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
						kMax: k + Math.ceil(tokenDepth(object)) - 1,
						cubes,
						convex: cellsLeftOver === 0
					};
				},
				grid
			);
		} else {
			const cube = grid.getCube(object);
			return {
				qMin: cube.q,
				qMax: cube.q,
				rMin: cube.r,
				rMax: cube.r,
				sMin: cube.s,
				sMax: cube.s,
				kMin: cube.k,
				kMax: cube.k,
				cubes: [cube],
				convex: true
			};
		}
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
					if (planarDelta <= planarDeltaLowerBound) break planarSearch;
				}
			}
		}
	}
	const kDelta = Math.max(0, volumeZ.kMin - volumeA.kMax, volumeA.kMin - volumeZ.kMax);
	const path = gridHexCachedPath(grid, planarDelta, kDelta);
	return discount ? discount(grid, path) : path.distance;
}

function gridlessDistance(grid, objectA, objectZ, discount) {
	const unitsPerPixel = 1 / gridUnitPixels(grid);
	const [volumeA, volumeZ] = [objectA, objectZ].map(object => {
		if (isTokenDocument(object)) {
			return tokenCached(
				object,
				'gridlessVolume',
				() => {
					const origin = grid.getTopLeftPoint({
						x: object.x,
						y: object.y,
						elevation: object.elevation
					});
					const halfWidthInSpaces = tokenWidth(object) / 2;
					const halfHeightInSpaces = tokenHeight(object) / 2;
					const halfDepthInSpaces = tokenDepth(object) / 2;
					let shape = 'box';
					if (tokenIsEllipseShape(object)) {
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
				},
				grid
			);
		} else {
			return {
				x: object.x * unitsPerPixel,
				y: object.y * unitsPerPixel,
				z: object.elevation,
				xRadius: 0,
				yRadius: 0,
				zRadius: 0,
				shape: 'box'
			};
		}
	});
	const gap = gridlessGap(grid, volumeA, volumeZ);
	const path = gridGridlessCachedPath(grid, gap.x, gap.y, gap.z);
	return discount ? discount(grid, path) : path.distance;
}

const NO_GAP = Object.freeze({x: 0, y: 0, z: 0});

// A vector in grid units across the gap.
function gridlessGap(grid, volumeA, volumeZ) {
	if (volumeA.x === volumeZ.x && volumeA.y === volumeZ.y && volumeA.z === volumeZ.z) {
		return NO_GAP;
	} else if (volumeA.shape === 'ellipsoid' || volumeZ.shape === 'ellipsoid') {
		const signatureA = `${volumeA.x}|${volumeA.y}|${volumeA.z}|${volumeA.xRadius}|${volumeA.yRadius}|${volumeA.zRadius}|${volumeA.shape}`;
		const signatureZ = `${volumeZ.x}|${volumeZ.y}|${volumeZ.z}|${volumeZ.xRadius}|${volumeZ.yRadius}|${volumeZ.zRadius}|${volumeZ.shape}`;
		const pairKey = signatureA < signatureZ ? `${signatureA}#${signatureZ}` : `${signatureZ}#${signatureA}`;
		return gridCachedPath(grid, pairKey, () => convexVolumeGap(volumeA, volumeZ));
	} else if (volumeA.shape === 'box' && volumeZ.shape === 'box') {
		return {
			x: Math.max(0, Math.abs(volumeA.x - volumeZ.x) - volumeA.xRadius - volumeZ.xRadius),
			y: Math.max(0, Math.abs(volumeA.y - volumeZ.y) - volumeA.yRadius - volumeZ.yRadius),
			z: Math.max(0, Math.abs(volumeA.z - volumeZ.z) - volumeA.zRadius - volumeZ.zRadius)
		};
	} else if (volumeA.shape === 'sphere' && volumeZ.shape === 'sphere') {
		return shortenedBy({x: volumeZ.x - volumeA.x, y: volumeZ.y - volumeA.y, z: volumeZ.z - volumeA.z}, volumeA.xRadius + volumeZ.xRadius);
	} else if (volumeA.shape === 'sphere' && volumeZ.shape === 'box') {
		return sphereBoxGap(volumeA, volumeZ);
	} else if (volumeA.shape === 'box' && volumeZ.shape === 'sphere') {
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
	if (length <= amount) return NO_GAP;
	const scale = (length - amount) / length;
	return {x: vector.x * scale, y: vector.y * scale, z: vector.z * scale};
}
