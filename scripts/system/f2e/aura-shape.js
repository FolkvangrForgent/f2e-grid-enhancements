import * as grids from '../../documents/grid.js';
import * as tokenDocuments from '../../documents/token.js';

const ROUNDING_TOLERANCE = 1e-9;

import * as volumes from '../../documents/volume.js';

export function tokenCenterTop(tokenOrPlaceable) {
	const token = tokenDocuments.asTokenDocument(tokenOrPlaceable);
	return {...token.getCenterPoint(), elevation: tokenDocuments.tokenTop(token)};
}

export function tokenCenterBottom(tokenOrPlaceable) {
	const token = tokenDocuments.asTokenDocument(tokenOrPlaceable);
	return {...token.getCenterPoint(), elevation: tokenDocuments.tokenBottom(token)};
}

const polygonsCache = tokenDocuments.createTokenCache();

function tokenPolygons(tokenOrPlaceable) {
	const token = tokenDocuments.asTokenDocument(tokenOrPlaceable);
	return polygonsCache(token, () => computePolygons(token));
}

function computePolygons(token) {
	if (token.scene.grid.isGridless) {
		const shapeData = tokenDocuments.tokenShapeData(token);
		const ShapeData = shapeData.type === 'ellipse' ? foundry.data.EllipseShapeData : foundry.data.RectangleShapeData;
		return new ShapeData(shapeData).polygons;
	}
	return tokenDocuments.offsetPolygons(token.scene.grid, tokenDocuments.tokenFootprintOffsets(token));
}

function tokenAuraFootprintOffsets(token, radius, hole) {
	const offsets = auraOffsetsInRange(token, radius);
	return (hole ? offsets.filter(offset => !offset.isOwn) : offsets).map(({i, j}) => ({i, j}));
}

// Measured like distance: core's measurePath across the gap to the nearest of the token's offsets. Empty on gridless scenes.
function auraOffsetsInRange(token, radius) {
	const grid = token.scene.grid;
	if (!grid.isSquare && !grid.isHexagonal) {
		return [];
	}
	const tokenOffsets = tokenDocuments.tokenFootprintOffsets(token);
	const inRange = tokenOffsets.map(({i, j}) => ({i, j, isOwn: true}));
	const ringsInRange = Math.floor(radius / grid.distance + ROUNDING_TOLERANCE);
	if (grid.isSquare) {
		// The token's offsets are a rectangle, and every diagonal rule grows with the gap along each axis, so an offset's
		// distance is that across its gap to the rectangle, and no offset farther than `ringsInRange` along either axis is in range.
		const rows = tokenOffsets.map(offset => offset.i);
		const columns = tokenOffsets.map(offset => offset.j);
		const [minI, maxI, minJ, maxJ] = [Math.min(...rows), Math.max(...rows), Math.min(...columns), Math.max(...columns)];
		for (let i = minI - ringsInRange; i <= maxI + ringsInRange; i++) {
			for (let j = minJ - ringsInRange; j <= maxJ + ringsInRange; j++) {
				const gapI = Math.max(minI - i, 0, i - maxI);
				const gapJ = Math.max(minJ - j, 0, j - maxJ);
				if (!gapI && !gapJ) {
					continue;
				}
				if (grids.gridSquareCachedPath(grid, gapI, gapJ, 0).distance <= radius + ROUNDING_TOLERANCE) {
					inRange.push({i, j, isOwn: false});
				}
			}
		}
		return inRange;
	}
	// on hex grids an offset's distance is its number of steps, so the offsets in range are grown a ring at a time
	const reachedKeys = new Set(tokenOffsets.map(offset => `${offset.i},${offset.j}`));
	let outerRing = tokenOffsets;
	for (let steps = 1; steps <= ringsInRange && outerRing.length; steps++) {
		const nextRing = [];
		for (const offset of outerRing) {
			for (const neighbour of grid.getAdjacentOffsets(offset)) {
				const key = `${neighbour.i},${neighbour.j}`;
				if (reachedKeys.has(key)) {
					continue;
				}
				reachedKeys.add(key);
				nextRing.push(neighbour);
				inRange.push({i: neighbour.i, j: neighbour.j, isOwn: false});
			}
		}
		outerRing = nextRing;
	}
	return inRange;
}

export function tokenAuraPolygons(tokenOrPlaceable, radius, hole) {
	const token = tokenDocuments.asTokenDocument(tokenOrPlaceable);
	if (token.scene.grid.isGridless) {
		return new foundry.data.EmanationShapeData({
			type: 'emanation',
			base: {...tokenDocuments.tokenShapeData(token), hole},
			radius: radius * grids.gridUnitPixels(token.scene.grid),
			gridBased: false
		}).polygons;
	}
	return tokenDocuments.offsetPolygons(token.scene.grid, tokenAuraFootprintOffsets(token, radius, hole));
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

const surfacePointsCache = tokenDocuments.createTokenCache();

export function tokenSurfacePoints(tokenOrPlaceable) {
	const token = tokenDocuments.asTokenDocument(tokenOrPlaceable);
	return surfacePointsCache(token, () => computeSurfacePoints(token));
}

function computeSurfacePoints(token) {
	return token.scene.grid.isHexagonal ? hexSurfacePoints(token) : boxOrEllipsoidSurfacePoints(token);
}

function hexSurfacePoints(token) {
	// the outline's corners and side midpoints every half space up its column, and on its top and bottom each offset's
	// centre, corners, and the points a quarter and half way to each neighbouring offset's centre
	const depth = tokenDocuments.tokenDepth(token);
	const bottom = tokenDocuments.tokenBottom(token);
	const top = tokenDocuments.tokenTop(token);
	const pointsByKey = new Map();
	const addPoint = (x, y, elevation) => {
		pointsByKey.set(`${Math.round(x * 100)}|${Math.round(y * 100)}|${Math.round(elevation * 100)}`, {
			x,
			y,
			elevation
		});
	};
	const offsets = tokenDocuments.tokenFootprintOffsets(token);
	const outlines = tokenPolygons(token);
	for (let height = 0; height <= depth; height += 0.5) {
		const elevation = bottom + height * token.scene.grid.distance;
		for (const {points} of outlines) {
			for (let index = 0; index < points.length; index += 2) {
				const next = (index + 2) % points.length;
				addPoint(points[index], points[index + 1], elevation);
				addPoint((points[index] + points[next]) / 2, (points[index + 1] + points[next + 1]) / 2, elevation);
			}
		}
	}
	for (const offset of offsets) {
		const center = token.scene.grid.getCenterPoint(offset);
		addPoint(center.x, center.y, top);
		addPoint(center.x, center.y, bottom);
		for (const neighbour of token.scene.grid.getAdjacentOffsets(offset)) {
			const neighbourCenter = token.scene.grid.getCenterPoint(neighbour);
			const quarterX = (center.x * 3 + neighbourCenter.x) / 4;
			const quarterY = (center.y * 3 + neighbourCenter.y) / 4;
			const halfX = (center.x + neighbourCenter.x) / 2;
			const halfY = (center.y + neighbourCenter.y) / 2;
			addPoint(quarterX, quarterY, top);
			addPoint(quarterX, quarterY, bottom);
			addPoint(halfX, halfY, top);
			addPoint(halfX, halfY, bottom);
		}
		for (const corner of token.scene.grid.getVertices(offset)) {
			addPoint(corner.x, corner.y, top);
			addPoint(corner.x, corner.y, bottom);
		}
	}
	return Array.from(pointsByKey.values());
}

// On square grids the box of the token's offsets (a tiny token fills the square under its centre, as in pf2e); on gridless
// scenes its own box or ellipsoid.
function boxOrEllipsoidSurfacePoints(token) {
	const isSquare = token.scene.grid.isSquare;
	const width = isSquare ? Math.ceil(tokenDocuments.tokenWidth(token)) : tokenDocuments.tokenWidth(token);
	const height = isSquare ? Math.ceil(tokenDocuments.tokenHeight(token)) : tokenDocuments.tokenHeight(token);
	const depth = tokenDocuments.tokenDepth(token);
	const corner = isSquare
		? token.scene.grid.getTopLeftPoint(volumes.volumeGridOffset(token.scene.grid, token, {width: tokenDocuments.tokenWidth(token), height: tokenDocuments.tokenHeight(token)}))
		: token;
	const topLeft = {x: corner.x, y: corner.y, elevation: tokenDocuments.tokenBottom(token)};
	const points = [];
	// samples about every half space along each side (exactly every half space on gridded scenes)
	const stepsX = Math.ceil(width * 2);
	const stepsY = Math.ceil(height * 2);
	const stepsZ = Math.ceil(depth * 2);
	if (tokenDocuments.tokenIsEllipseShape(token)) {
		// a Fibonacci lattice on the ellipsoid, with as many points as the box of the same size gets
		const latticePointCount = (stepsX + 1) * (stepsY + 1) * (stepsZ + 1) - Math.max(0, stepsX - 1) * Math.max(0, stepsY - 1) * Math.max(0, stepsZ - 1);
		const middleX = topLeft.x + (width / 2) * token.scene.grid.size;
		const middleY = topLeft.y + (height / 2) * token.scene.grid.size;
		const middleElevation = topLeft.elevation + (depth / 2) * token.scene.grid.distance;
		for (let index = 0; index < latticePointCount; index++) {
			const unitZ = latticePointCount > 1 ? 1 - (2 * index) / (latticePointCount - 1) : 0;
			const unitRadius = Math.sqrt(Math.max(0, 1 - unitZ * unitZ));
			const angle = index * GOLDEN_ANGLE;
			points.push({
				x: middleX + (width / 2) * unitRadius * Math.cos(angle) * token.scene.grid.size,
				y: middleY + (height / 2) * unitRadius * Math.sin(angle) * token.scene.grid.size,
				elevation: middleElevation + (depth / 2) * unitZ * token.scene.grid.distance
			});
		}
	} else if (tokenDocuments.tokenIsRectangleShape(token)) {
		for (let stepX = 0; stepX <= stepsX; stepX++) {
			for (let stepY = 0; stepY <= stepsY; stepY++) {
				for (let stepZ = 0; stepZ <= stepsZ; stepZ++) {
					const isOnFace = stepX === 0 || stepX === stepsX || stepY === 0 || stepY === stepsY || stepZ === 0 || stepZ === stepsZ;
					if (!isOnFace) {
						continue;
					}
					points.push({
						x: topLeft.x + ((stepX * width) / stepsX) * token.scene.grid.size,
						y: topLeft.y + ((stepY * height) / stepsY) * token.scene.grid.size,
						elevation: topLeft.elevation + ((stepZ * depth) / stepsZ) * token.scene.grid.distance
					});
				}
			}
		}
	}
	return points;
}
