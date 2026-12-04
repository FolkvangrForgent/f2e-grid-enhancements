import * as patches from '../../foundry/patch.js';
import * as clippers from '../../geometry/clipper.js';
import * as edgeGeometry from '../../geometry/edges.js';

// A shape is a PIXI.Polygon (its main outline) with `holes` (PIXI.Polygon[]) and `islands` (further outlines, each with its own
// `holes`).

export function boundingBox(flatPath, margin = 0) {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (let index = 0; index < flatPath.length; index += 2) {
		minX = Math.min(minX, flatPath[index]);
		maxX = Math.max(maxX, flatPath[index]);
		minY = Math.min(minY, flatPath[index + 1]);
		maxY = Math.max(maxY, flatPath[index + 1]);
	}
	return {minX: minX - margin, minY: minY - margin, maxX: maxX + margin, maxY: maxY + margin};
}

export function distanceToOutline(flatPath, x, y) {
	let nearest = Infinity;
	for (let index = 0; index < flatPath.length; index += 2) {
		const next = (index + 2) % flatPath.length;
		nearest = Math.min(nearest, edgeGeometry.distanceToSegment(x, y, flatPath[index], flatPath[index + 1], flatPath[next], flatPath[next + 1]));
	}
	return nearest;
}

// Smaller or thinner pieces and holes are rounding slivers.
export const MIN_PIECE_AREA_SQUARE_PIXELS = 4;
export const MIN_PIECE_WIDTH_PIXELS = 0.5;
export const MIN_ORIGIN_DISTANCE_FROM_OUTLINE = 0.05;

export function perimeter(flatPath) {
	let length = 0;
	for (let index = 0; index < flatPath.length; index += 2) {
		const next = (index + 2) % flatPath.length;
		length += Math.hypot(flatPath[next] - flatPath[index], flatPath[next + 1] - flatPath[index + 1]);
	}
	return length || 1;
}

export const inPiece = (piece, isInShape) => isInShape(piece) && !piece.holes?.some(isInShape);
// Holes get the opposite winding.
export const shapePaths = (shape, outlineWinding = 1) =>
	[shape, ...(shape.islands ?? [])].flatMap(piece => [clippers.withWinding(piece.points, outlineWinding), ...(piece.holes ?? []).map(hole => clippers.withWinding(hole.points, -outlineWinding))]);

// No pieces empties the polygon.
export function setPieces(polygon, pieces) {
	const [main, ...islands] = pieces;
	polygon.points = main ? main.points : [];
	polygon.holes = main?.holes.length ? main.holes : null;
	polygon.islands = islands.length ? islands : null;
}

// Core only ever gives PolygonMesher#triangulate one contour.

export function drawMasksWithHolesAndIslands() {
	for (const path of ['PIXI.LegacyGraphics', 'PIXI.Graphics']) {
		patches.add(`${path}.prototype.drawShape`, (wrapped, graphics, shape, ...args) => {
			const result = wrapped(shape, ...args);
			if (shape?.holes?.length) {
				graphics.beginHole();
				for (const hole of shape.holes) {
					graphics.drawShape(hole);
				}
				graphics.endHole();
			}
			for (const island of shape?.islands ?? []) {
				graphics.drawShape(island);
			}
			return result;
		});
	}
}
// Core works bounds out from the main outline alone.
export function boundsWithIslands(polygon) {
	const bounds = polygon.getBounds();
	for (const island of polygon.islands ?? []) {
		bounds.enlarge(island.getBounds());
	}
	return bounds;
}
