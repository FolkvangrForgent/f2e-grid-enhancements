// Cutting a source's shape (core's sweep without walls) to the floors it lights, into a main piece with its holes and islands.

import {piecesCutToLitFloors} from '../../crate/floors-codec.js';
import * as log from '../../foundry/log.js';
import {fromClipperPath, outlinesWithTheirHoles, signedArea} from '../../geometry/clipper.js';
import {encodedLitFloors} from '../floors/index.js';
import {boundingBox, distanceToOutline, inPiece, MIN_ORIGIN_DISTANCE_FROM_OUTLINE, MIN_PIECE_AREA_SQUARE_PIXELS, MIN_PIECE_WIDTH_PIXELS, perimeter, setPieces} from './polygon-holes.js';

// The main piece comes first: the one around the origin (the source), else, when the origin is on an outline or in no piece
// (a shadow covers it), the largest.
export const piecesFromClipperTree = tree =>
	[...outlinesWithTheirHoles(tree.Childs())].map(({contour, holes}) => {
		const outline = new PIXI.Polygon(fromClipperPath(contour));
		outline.holes = holes.map(hole => new PIXI.Polygon(fromClipperPath(hole)));
		return outline;
	});

export function mainPieceFirst(cutPieces, origin) {
	// a long hairline has area, but its width (twice its area over its perimeter) is nothing
	const isSliver = polygon => {
		const area = Math.abs(signedArea(polygon.points));
		return area < MIN_PIECE_AREA_SQUARE_PIXELS || (2 * area) / perimeter(polygon.points) < MIN_PIECE_WIDTH_PIXELS;
	};
	const pieces = [];
	for (const piece of cutPieces) {
		piece.holes = piece.holes.filter(hole => !isSliver(hole));
		if (!isSliver(piece)) pieces.push(piece);
	}
	if (!pieces.length) return pieces;
	const holdsOrigin = piece => distanceToOutline(piece.points, origin.x, origin.y) > MIN_ORIGIN_DISTANCE_FROM_OUTLINE && inPiece(piece, polygon => polygon.contains(origin.x, origin.y));
	let mainIndex = pieces.findIndex(holdsOrigin);
	if (mainIndex < 0) {
		const areas = pieces.map(piece => Math.abs(signedArea(piece.points)));
		mainIndex = areas.indexOf(Math.max(...areas));
	}
	const [main] = pieces.splice(mainIndex, 1);
	return [main, ...pieces];
}

export const TYPES_DRAWN_FROM_BARRIERS = new Set(['light', 'darkness', 'sight', 'sound']);

export const CUT_BY_BARRIERS_CONFIG_KEY = 'f2eGridEnhancementsBarriers';

// No barrier cuts a polygon whose walls are off either.
export const areWallsOff = config => config.edgeTypes?.wall === false || config.edgeTypes?.wall?.mode === 0;

// Leaves the polygon as it was, flagged, if this fails.
export function cutToLitFloors(polygon) {
	polygon.holes = null;
	polygon.islands = null;
	if (polygon.points.length < 6) return;
	const {origin, config} = polygon;
	try {
		const box = boundingBox(polygon.points, 2);
		const encodedLit = encodedLitFloors(
			{
				scene: config.level?.parent ?? canvas.scene,
				origin,
				type: config.type,
				level: config.level,
				radius: config.radius,
				// a darkness sweeps with a padded radius; what it casts onto surfaces is its own
				sphereRadius: config.source?.radius ?? config.radius,
				externalRadius: config.externalRadius ?? 0,
				useThreshold: config.useThreshold ?? false,
				priority: config.priority ?? 0,
				sourceId: config.source?.sourceId,
				pointSource: config.source
			},
			box
		);
		const cutPieces = piecesCutToLitFloors(polygon.points, encodedLit);
		setPieces(polygon, mainPieceFirst(cutPieces, origin));
	} catch (error) {
		polygon.f2eGridEnhancementsFailed = true;
		log.error("could not draw a source from barriers; using core's sweep", error);
	}
}
