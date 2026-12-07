// Cutting a source's shape (core's sweep without walls) to the floors it lights, into a main piece with its holes and islands.

import * as floorsCodec from '../../crate/floors-codec.js';
import * as logs from '../../foundry/log.js';
import * as clippers from '../../geometry/clipper.js';
import * as edgeGeometry from '../../geometry/edges.js';
import * as floors from '../floors/index.js';
import * as gridSpaces from '../grid-spaces.js';
import * as polygonHoles from './polygon-holes.js';

// The main piece comes first: the one around the origin (the source), else, when the origin is on an outline or in no piece
// (a shadow covers it), the largest.
export const piecesFromClipperTree = tree =>
	[...clippers.outlinesWithTheirHoles(tree.Childs())].map(({contour, holes}) => {
		const outline = new PIXI.Polygon(clippers.fromClipperPath(contour));
		outline.holes = holes.map(hole => new PIXI.Polygon(clippers.fromClipperPath(hole)));
		return outline;
	});

export function mainPieceFirst(cutPieces, origin) {
	// a long hairline has area, but its width (twice its area over its perimeter) is nothing
	const isSliver = polygon => {
		const area = Math.abs(clippers.signedArea(polygon.points));
		return area < polygonHoles.MIN_PIECE_AREA_SQUARE_PIXELS || (2 * area) / polygonHoles.perimeter(polygon.points) < polygonHoles.MIN_PIECE_WIDTH_PIXELS;
	};
	const pieces = [];
	for (const piece of cutPieces) {
		piece.holes = piece.holes.filter(hole => !isSliver(hole));
		if (!isSliver(piece)) {
			pieces.push(piece);
		}
	}
	if (!pieces.length) {
		return pieces;
	}
	const holdsOrigin = piece =>
		polygonHoles.distanceToOutline(piece.points, origin.x, origin.y) > polygonHoles.MIN_ORIGIN_DISTANCE_FROM_OUTLINE && polygonHoles.inPiece(piece, polygon => polygon.contains(origin.x, origin.y));
	let mainIndex = pieces.findIndex(holdsOrigin);
	if (mainIndex < 0) {
		const areas = pieces.map(piece => Math.abs(clippers.signedArea(piece.points)));
		mainIndex = areas.indexOf(Math.max(...areas));
	}
	const [main] = pieces.splice(mainIndex, 1);
	return [main, ...pieces];
}

export const TYPES_DRAWN_FROM_BARRIERS = new Set(['light', 'darkness', 'sight', 'sound']);

// The polygons the cut failed on, drawn again with core's sweep.
export const failedPolygons = new WeakSet();

// Leaves the polygon as it was, flagged, if this fails.
export function cutToLitFloors(polygon) {
	polygon.holes = null;
	polygon.islands = null;
	polygon.litFromElevation = null;
	polygon.floorDrops = null;
	if (polygon.points.length < 6) {
		return;
	}
	const {origin, config} = polygon;
	try {
		const box = edgeGeometry.boundsOfFlatPaths([polygon.points], 2);
		const {paths: encodedLit, elevation: litFromElevation} = floors.encodedLitFloors(
			{
				scene: config.level?.parent ?? canvas.scene,
				origin,
				type: config.type,
				level: config.level,
				radius: config.radius,
				// a darkness sweeps with a padded radius, and one by grid spaces farther; they reach their swept radius
				// a vision range sets its own (vision-range.js); a line of sight has none
				sphereRadius:
					config.sphereRadius ??
					(config.type === 'sight' ? Infinity : gridSpaces.isBySpaces(config.source) ? gridSpaces.sweepRadius(config.source.radius, canvas.grid) : (config.source?.radius ?? config.radius)),
				externalRadius: config.externalRadius ?? 0,
				useThreshold: config.useThreshold ?? false,
				priority: config.priority ?? 0,
				// a source's range polygons are queued apart from its line of sight (vision-range.js)
				sourceId: config.source?.sourceId && (config.rangeRole ? `${config.source.sourceId}.${config.rangeRole}-range` : config.source.sourceId),
				pointSource: config.source
			},
			box
		);
		polygon.litFromElevation = litFromElevation;
		const cutPieces = floorsCodec.piecesCutToLitFloors(polygon.points, encodedLit);
		polygonHoles.setPieces(polygon, mainPieceFirst(cutPieces, origin));
		polygon.floorDrops = floorsCodec.floorDropsOf(encodedLit);
	} catch (error) {
		failedPolygons.add(polygon);
		logs.error("could not draw a source from barriers; using core's sweep", error);
	}
}
