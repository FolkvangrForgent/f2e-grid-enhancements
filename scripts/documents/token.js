// Dropped whenever tokenSignature changes, so a token index rebuilt after one token moves, or an aura tested against
// the same tokens again, reuses every other token's values.
const geometryCachesByToken = new WeakMap();

// A Token placeable's document; anything else (a TokenDocument, a point) as it is.
export const asTokenDocument = object => (object?.document?.documentName === 'Token' ? object.document : object);

const SETTLED_FIELDS = ['x', 'y', 'elevation', 'width', 'height', 'depth', 'shape', 'level'];

// The token where its move ends. Core moves a token document's own fields along while it animates (its source data is the
// destination), so mid-animation this is a copy made from its source data; otherwise the token itself, keeping its caches.
export function settledToken(token) {
	const source = token._source;
	if (SETTLED_FIELDS.every(field => token[field] === source[field])) return token;
	return token.clone({}, {keepId: true});
}

function tokenSignature(token) {
	return `${token.x}|${token.y}|${token.elevation}|${token.width}|${token.height}|${token.depth}|${token.shape}`;
}

// Cached values are shared: callers must not change them.
export function tokenCached(token, valueName, computeValue, grid = token.scene.grid) {
	const signature = tokenSignature(token);
	let cache = geometryCachesByToken.get(token);
	if (cache?.signature !== signature || cache.grid !== grid) geometryCachesByToken.set(token, (cache = {signature, grid, values: new Map()}));
	let value = cache.values.get(valueName);
	if (value === undefined) cache.values.set(valueName, (value = computeValue()));
	return value;
}

const TINY_SIZE = 0.5;
const LARGEST_SIZE_ROUNDED_TO_TINY = 0.75;

function tokenSizeInSpaces(tokenOrPlaceable, dimension) {
	const token = asTokenDocument(tokenOrPlaceable);
	const size = token[dimension];
	if (token.scene.grid.isGridless) return Math.max(size, TINY_SIZE);
	return size < LARGEST_SIZE_ROUNDED_TO_TINY ? TINY_SIZE : Math.round(size);
}

export const tokenWidth = token => tokenSizeInSpaces(token, 'width');
export const tokenHeight = token => tokenSizeInSpaces(token, 'height');
export const tokenDepth = token => tokenSizeInSpaces(token, 'depth');

export function tokenBottom(tokenOrPlaceable) {
	const token = asTokenDocument(tokenOrPlaceable);
	return token.scene.grid.isGridless ? token.elevation : token._positionToGridOffset().k * token.scene.grid.distance;
}

export function tokenTop(tokenOrPlaceable) {
	const token = asTokenDocument(tokenOrPlaceable);
	return tokenBottom(token) + tokenDepth(token) * token.scene.grid.distance;
}

export function tokenCenterMiddle(tokenOrPlaceable) {
	const token = asTokenDocument(tokenOrPlaceable);
	return {...token.getCenterPoint(), elevation: (tokenBottom(token) + tokenTop(token)) / 2};
}

const {ELLIPSE_1, ELLIPSE_2, TRAPEZOID_1, TRAPEZOID_2, RECTANGLE_1, RECTANGLE_2} = CONST.TOKEN_SHAPES;
// Square grids draw every shape as a rectangle; gridless ones draw a trapezoid as a rectangle.
const SQUARE_GRID_SHAPES = {[ELLIPSE_1]: RECTANGLE_1, [TRAPEZOID_1]: RECTANGLE_1, [RECTANGLE_1]: RECTANGLE_1, [ELLIPSE_2]: RECTANGLE_2, [TRAPEZOID_2]: RECTANGLE_2, [RECTANGLE_2]: RECTANGLE_2};
const GRIDLESS_SHAPES = {[ELLIPSE_1]: ELLIPSE_1, [ELLIPSE_2]: ELLIPSE_2, [TRAPEZOID_1]: RECTANGLE_1, [RECTANGLE_1]: RECTANGLE_1, [TRAPEZOID_2]: RECTANGLE_2, [RECTANGLE_2]: RECTANGLE_2};

function tokenShape(tokenOrPlaceable) {
	const token = asTokenDocument(tokenOrPlaceable);
	const {grid} = token.scene;
	if (grid.isSquare) return SQUARE_GRID_SHAPES[token.shape];
	if (grid.isGridless) return GRIDLESS_SHAPES[token.shape];
	return token.shape;
}

export function tokenIsEllipseShape(token) {
	const shape = tokenShape(token);
	return shape === ELLIPSE_1 || shape === ELLIPSE_2;
}

export function tokenIsRectangleShape(token) {
	const shape = tokenShape(token);
	return shape === RECTANGLE_1 || shape === RECTANGLE_2;
}

export function tokenShapeData(tokenOrPlaceable) {
	const token = asTokenDocument(tokenOrPlaceable);
	return tokenCached(token, 'shapeData', () => computeShapeData(token));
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

const ALTERNATE_SHAPES = {[ELLIPSE_1]: ELLIPSE_2, [ELLIPSE_2]: ELLIPSE_1, [TRAPEZOID_1]: TRAPEZOID_2, [TRAPEZOID_2]: TRAPEZOID_1, [RECTANGLE_1]: RECTANGLE_2, [RECTANGLE_2]: RECTANGLE_1};

export const tokenShapeAlternate = tokenOrPlaceable => ALTERNATE_SHAPES[asTokenDocument(tokenOrPlaceable).shape];

export function tokenFootprintOffsets(tokenOrPlaceable) {
	const token = asTokenDocument(tokenOrPlaceable);
	return tokenCached(token, 'footprintOffsets', () => computeFootprintOffsets(token));
}

function computeFootprintOffsets(token) {
	const offsets = [];
	const width = tokenWidth(token);
	const height = tokenHeight(token);
	const {i: minI, j: minJ} = token._positionToGridOffset({width, height});
	if (token.scene.grid.isSquare) {
		const maxI = minI + Math.ceil(height);
		const maxJ = minJ + Math.ceil(width);
		for (let i = minI; i < maxI; i++) {
			for (let j = minJ; j < maxJ; j++) {
				offsets.push({i, j});
			}
		}
	} else if (token.scene.grid.isHexagonal) {
		const {even, odd} = foundry.documents.BaseToken._getHexagonalOffsets(width, height, tokenShape(token), token.scene.grid.columns);
		for (const offset of ((token.scene.grid.columns ? minJ : minI) % 2 === 0) === token.scene.grid.even ? even : odd) {
			offsets.push({i: minI + offset.i, j: minJ + offset.j});
		}
	}
	return offsets;
}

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
			if (unmatchedEdges.delete(`${endKey}>${startKey}`)) continue;
			unmatchedEdges.set(`${startKey}>${endKey}`, {start, end, startKey, endKey});
		}
	}
	const edgeByStartKey = new Map();
	for (const edge of unmatchedEdges.values()) edgeByStartKey.set(edge.startKey, edge);
	const polygons = [];
	while (edgeByStartKey.size) {
		const points = [];
		let edge = edgeByStartKey.values().next().value;
		while (edge) {
			edgeByStartKey.delete(edge.startKey);
			points.push(edge.start.x, edge.start.y);
			edge = edgeByStartKey.get(edge.endKey);
		}
		if (points.length >= 6) polygons.push(new PIXI.Polygon(points));
	}
	return polygons.sort((first, second) => second.points.length - first.points.length);
}
