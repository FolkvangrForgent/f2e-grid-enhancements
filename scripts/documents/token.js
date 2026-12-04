import * as volumes from './volume.js';

// A token's geometry is its document's, as a volume (volume.js) on its scene's grid.

// A Token placeable's document; anything else (a TokenDocument, a point) as it is.
export const asTokenDocument = object => (object?.document?.documentName === 'Token' ? object.document : object);

const SETTLED_FIELDS = ['x', 'y', 'elevation', 'width', 'height', 'depth', 'shape', 'level'];

// The token where its move ends. Core moves a token document's own fields along while it animates (its source data is the
// destination), so mid-animation this is a copy made from its source data; otherwise the token itself, keeping its caches.
export function settledToken(token) {
	const source = token._source;
	if (SETTLED_FIELDS.every(field => token[field] === source[field])) {
		return token;
	}
	return token.clone({}, {keepId: true});
}

const onScene = (tokenOrPlaceable, measure) => {
	const token = asTokenDocument(tokenOrPlaceable);
	return measure(token.scene.grid, token);
};

// A cache for one kind of value, as createVolumeCache's, for a token on its scene's grid. Cached values are shared: callers
// must not change them.
export function createTokenCache(maxValuesPerGrid) {
	const cache = volumes.createVolumeCache(maxValuesPerGrid);
	return (tokenOrPlaceable, computeValue) => onScene(tokenOrPlaceable, (grid, token) => cache(grid, token, computeValue));
}

export const tokenWidth = tokenOrPlaceable => onScene(tokenOrPlaceable, volumes.volumeWidth);
export const tokenHeight = tokenOrPlaceable => onScene(tokenOrPlaceable, volumes.volumeHeight);
export const tokenDepth = tokenOrPlaceable => onScene(tokenOrPlaceable, volumes.volumeDepth);
export const tokenIsEllipseShape = tokenOrPlaceable => onScene(tokenOrPlaceable, volumes.volumeIsEllipseShape);
export const tokenIsRectangleShape = tokenOrPlaceable => onScene(tokenOrPlaceable, volumes.volumeIsRectangleShape);
export const tokenIsTrapezoidShape = tokenOrPlaceable => onScene(tokenOrPlaceable, volumes.volumeIsTrapezoidShape);
export const tokenFootprintOffsets = tokenOrPlaceable => onScene(tokenOrPlaceable, volumes.volumeFootprintOffsets);

export function tokenBottom(tokenOrPlaceable) {
	const token = asTokenDocument(tokenOrPlaceable);
	const {grid} = token.scene;
	return grid.isGridless ? token.elevation : volumes.volumeGridOffset(grid, token).k * grid.distance;
}

export function tokenTop(tokenOrPlaceable) {
	const token = asTokenDocument(tokenOrPlaceable);
	return tokenBottom(token) + tokenDepth(token) * token.scene.grid.distance;
}

export function tokenCenterMiddle(tokenOrPlaceable) {
	const token = asTokenDocument(tokenOrPlaceable);
	return {...token.getCenterPoint(), elevation: (tokenBottom(token) + tokenTop(token)) / 2};
}

const shapeDataCache = createTokenCache();

export function tokenShapeData(tokenOrPlaceable) {
	const token = asTokenDocument(tokenOrPlaceable);
	return shapeDataCache(token, () => computeShapeData(token));
}

function computeShapeData(token) {
	if (!token.scene.grid.isGridless) {
		return {type: 'polygon', points: offsetPolygons(token.scene.grid, tokenFootprintOffsets(token))[0].points};
	}
	const width = tokenWidth(token) * token.scene.grid.size;
	const height = tokenHeight(token) * token.scene.grid.size;
	if (tokenIsEllipseShape(token)) {
		return {type: 'ellipse', x: token.x + width / 2, y: token.y + height / 2, radiusX: width / 2, radiusY: height / 2};
	}
	return {type: 'rectangle', x: token.x, y: token.y, width, height};
}

const {ELLIPSE_1, ELLIPSE_2, TRAPEZOID_1, TRAPEZOID_2, RECTANGLE_1, RECTANGLE_2} = CONST.TOKEN_SHAPES;
const ALTERNATE_SHAPES = {[ELLIPSE_1]: ELLIPSE_2, [ELLIPSE_2]: ELLIPSE_1, [TRAPEZOID_1]: TRAPEZOID_2, [TRAPEZOID_2]: TRAPEZOID_1, [RECTANGLE_1]: RECTANGLE_2, [RECTANGLE_2]: RECTANGLE_1};

export const tokenShapeAlternate = tokenOrPlaceable => ALTERNATE_SHAPES[asTokenDocument(tokenOrPlaceable).shape];

// The outline of some grid offsets as polygons, the largest first. Each offset adds its sides as directed edges; a
// side shared by two offsets appears once in each direction and cancels, leaving the outline, whose edges are chained into
// closed loops.
export function offsetPolygons(grid, offsets) {
	const unmatchedEdges = new Map();
	for (const offset of offsets) {
		const vertices = grid.getVertices(offset);
		for (let index = 0; index < vertices.length; index++) {
			const start = vertices[index];
			const end = vertices[(index + 1) % vertices.length];
			// vertices shared by neighbouring offsets differ by rounding, so they are matched to a hundredth of a pixel
			const startKey = `${Math.round(start.x * 100)},${Math.round(start.y * 100)}`;
			const endKey = `${Math.round(end.x * 100)},${Math.round(end.y * 100)}`;
			if (unmatchedEdges.delete(`${endKey}>${startKey}`)) {
				continue;
			}
			unmatchedEdges.set(`${startKey}>${endKey}`, {start, end, startKey, endKey});
		}
	}
	const edgeByStartKey = new Map();
	for (const edge of unmatchedEdges.values()) {
		edgeByStartKey.set(edge.startKey, edge);
	}
	const polygons = [];
	while (edgeByStartKey.size) {
		const points = [];
		let edge = edgeByStartKey.values().next().value;
		while (edge) {
			edgeByStartKey.delete(edge.startKey);
			points.push(edge.start.x, edge.start.y);
			edge = edgeByStartKey.get(edge.endKey);
		}
		if (points.length >= 6) {
			polygons.push(new PIXI.Polygon(points));
		}
	}
	return polygons.sort((first, second) => second.points.length - first.points.length);
}
