// A volume is {x, y, elevation, width, height, depth, shape}: x and y its top-left corner in pixels, its size in grid spaces,
// as on a token (a TokenDocument is one). Its size and shape follow the grid it is measured on: a size it leaves out is 0,
// rounded up like a token's to the smallest size, and its shape defaults to core's token default. token.js gives a token's
// on its scene's grid.

import * as caches from '../cache.js';

// A cache for one kind of value, looked up by the volume's fields, not by the object holding them: a copy (a token
// mid-animation), a plain object made for one call, or a token back where it stood finds the value measured before. Each
// grid keeps its most recently used ones.
export function createVolumeCache(maxValuesPerGrid = 2048) {
	const cacheOf = caches.create(maxValuesPerGrid);
	return (grid, volume, computeValue) => cacheOf(grid).getOrCompute(`${volume.x}|${volume.y}|${volume.elevation}|${volume.width}|${volume.height}|${volume.depth}|${volume.shape}`, computeValue);
}

// A size in grid spaces: gridless keeps it, at least the tiny size (0.5); gridded scenes round it to whole spaces, below 0.75
// to the tiny size.
export function volumeWidth(grid, volume) {
	const size = volume.width ?? 0;
	if (grid.isGridless) {
		return Math.max(size, 0.5);
	}
	return size < 0.75 ? 0.5 : Math.round(size);
}

export function volumeHeight(grid, volume) {
	const size = volume.height ?? 0;
	if (grid.isGridless) {
		return Math.max(size, 0.5);
	}
	return size < 0.75 ? 0.5 : Math.round(size);
}

export function volumeDepth(grid, volume) {
	const size = volume.depth ?? 0;
	if (grid.isGridless) {
		return Math.max(size, 0.5);
	}
	return size < 0.75 ? 0.5 : Math.round(size);
}

export function volumeShape(grid, volume) {
	const {ELLIPSE_1, ELLIPSE_2, TRAPEZOID_1, TRAPEZOID_2, RECTANGLE_1, RECTANGLE_2} = CONST.TOKEN_SHAPES;
	const shape = volume.shape ?? RECTANGLE_1;
	// Square grids draw every shape as a rectangle; gridless ones draw a trapezoid as a rectangle.
	if (grid.isSquare) {
		return {[ELLIPSE_1]: RECTANGLE_1, [TRAPEZOID_1]: RECTANGLE_1, [RECTANGLE_1]: RECTANGLE_1, [ELLIPSE_2]: RECTANGLE_2, [TRAPEZOID_2]: RECTANGLE_2, [RECTANGLE_2]: RECTANGLE_2}[shape];
	}
	if (grid.isGridless) {
		return {[ELLIPSE_1]: ELLIPSE_1, [ELLIPSE_2]: ELLIPSE_2, [TRAPEZOID_1]: RECTANGLE_1, [RECTANGLE_1]: RECTANGLE_1, [TRAPEZOID_2]: RECTANGLE_2, [RECTANGLE_2]: RECTANGLE_2}[shape];
	}
	return shape;
}

export function volumeIsEllipseShape(grid, volume) {
	const shape = volumeShape(grid, volume);
	return shape === CONST.TOKEN_SHAPES.ELLIPSE_1 || shape === CONST.TOKEN_SHAPES.ELLIPSE_2;
}

export function volumeIsRectangleShape(grid, volume) {
	const shape = volumeShape(grid, volume);
	return shape === CONST.TOKEN_SHAPES.RECTANGLE_1 || shape === CONST.TOKEN_SHAPES.RECTANGLE_2;
}

export function volumeIsTrapezoidShape(grid, volume) {
	const shape = volumeShape(grid, volume);
	return shape === CONST.TOKEN_SHAPES.TRAPEZOID_1 || shape === CONST.TOKEN_SHAPES.TRAPEZOID_2;
}

// Core's TokenDocument#_positionToGridOffset, for any volume: the offset of its top-left space.
export function volumeGridOffset(grid, volume, {width = volume.width ?? 0, height = volume.height ?? 0} = {}) {
	let x = Math.round(volume.x);
	let y = Math.round(volume.y);
	const {elevation} = volume;
	if (grid.isGridless) {
		return grid.getOffset({x, y, elevation});
	}
	const roundedWidth = Math.max(Math.round(width * 2) / 2, 0.5);
	const roundedHeight = Math.max(Math.round(height * 2) / 2, 0.5);
	if (grid.isSquare) {
		x += grid.size * (Number.isInteger(roundedWidth) ? 0.5 : 0.25);
		y += grid.size * (Number.isInteger(roundedHeight) ? 0.5 : 0.25);
	} else {
		const {anchor} = foundry.documents.BaseToken._getHexagonalOffsets(roundedWidth, roundedHeight, volume.shape ?? CONST.TOKEN_SHAPES.RECTANGLE_1, grid.columns);
		x += grid.sizeX * anchor.x;
		y += grid.sizeY * anchor.y;
	}
	return grid.getOffset({x, y, elevation});
}

// The grid offsets it covers, on square and hex grids.
const footprintOffsetsCache = createVolumeCache();

export function volumeFootprintOffsets(grid, volume) {
	return footprintOffsetsCache(grid, volume, () => computeFootprintOffsets(grid, volume));
}

function computeFootprintOffsets(grid, volume) {
	const offsets = [];
	const width = volumeWidth(grid, volume);
	const height = volumeHeight(grid, volume);
	const {i: minI, j: minJ} = volumeGridOffset(grid, volume, {width, height});
	if (grid.isSquare) {
		const maxI = minI + Math.ceil(height);
		const maxJ = minJ + Math.ceil(width);
		for (let i = minI; i < maxI; i++) {
			for (let j = minJ; j < maxJ; j++) {
				offsets.push({i, j});
			}
		}
	} else if (grid.isHexagonal) {
		const {even, odd} = foundry.documents.BaseToken._getHexagonalOffsets(width, height, volumeShape(grid, volume), grid.columns);
		for (const offset of ((grid.columns ? minJ : minI) % 2 === 0) === grid.even ? even : odd) {
			offsets.push({i: minI + offset.i, j: minJ + offset.j});
		}
	}
	return offsets;
}
