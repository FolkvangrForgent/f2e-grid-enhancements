// Lights with the Light by Grid Distance option light a space when their shape reaches into it and its centre is within the radius by the
// grid's measure, elevation included. The shape becomes the union of those spaces cut to the shape itself, so walls and
// shadows keep their edges and nothing shows past them, each space drawn at its centre's distance.
// Gridless scenes and animated lights (whose patterns are drawn in plan) draw them as any other. They snap only to grid
// intersections, where the grid measures alike to every space around them (a burst's origin), or to centres for a dim radius
// of a half grid distance.

import * as constants from '../constants.js';
import * as patches from '../foundry/patch.js';
import * as clippers from '../geometry/clipper.js';
import * as edgeGeometry from '../geometry/edges.js';
import * as light from './light.js';
import * as cut from './visualizer/cut.js';
import * as polygonHoles from './visualizer/polygon-holes.js';

export const FLAG = 'light-grid-distance';

// How far a grid's measure reaches past the Euclidean one: a cube's corner (equidistant diagonals, elevation included).
const GRID_REACH = Math.sqrt(3);

// How far a space's corners lie from its centre (pixels).
function spaceReach(grid) {
	if (grid.isGridless) {
		return 0;
	}
	const center = grid.getCenterPoint({i: 0, j: 0});
	return Math.max(...grid.getVertices({i: 0, j: 0}).map(vertex => Math.hypot(vertex.x - center.x, vertex.y - center.y)));
}

// How far a source by grid spaces sweeps (pixels), in plan and in 3D: past every point of the spaces whose centres are within
// `radius` by the grid's measure, their far corners included.
export const sweepRadius = (radius, grid) => radius * GRID_REACH + spaceReach(grid);

const SOURCE_TYPES = new Set(['light', 'darkness']);

// Whether a light or darkness source has the option, on any grid (a gridless scene still ignores its attenuation and
// animation). A replica's document is on f2eDocument (source-replicas.js).
export function hasGridDistance(source) {
	return SOURCE_TYPES.has(source?.constructor?.sourceType) && !!(source.object?.document ?? source.f2eDocument)?.getFlag(constants.MODULE_ID, FLAG);
}

// Whether the source is drawn and tested by grid spaces: it has the option and the scene has a grid.
export const isBySpaces = source => !!globalThis.canvas?.grid && !canvas.grid.isGridless && hasGridDistance(source);

// From the lit floors' drops below the light (crate/floors-codec.js floorDropsOf); the light's own elevation when unknown.
function floorElevationAt(floorDrops, x, y, sourceElevation, distancePixels) {
	if (!floorDrops?.length) {
		return sourceElevation;
	}
	let offset = 1;
	for (let floor = 0; floor < floorDrops[0]; floor++) {
		const [dropAtOrigin, dropPerX, dropPerY] = [floorDrops[offset], floorDrops[offset + 1], floorDrops[offset + 2]];
		offset += 3;
		const pathCount = floorDrops[offset++];
		const paths = [];
		for (let path = 0; path < pathCount; path++) {
			const pointCount = floorDrops[offset++];
			paths.push(floorDrops.subarray(offset, offset + 2 * pointCount));
			offset += 2 * pointCount;
		}
		if (edgeGeometry.isInsideFlatPaths(paths, x, y)) {
			return sourceElevation - (dropAtOrigin + dropPerX * x + dropPerY * y) / distancePixels;
		}
	}
	return sourceElevation;
}

// in the radius, from the source's origin ({x, y, elevation}), by the scene's grid
function gridDistance(scene, from, point, radius) {
	const {x, y, elevation = 0} = from;
	const units = scene.grid.measurePath([{x, y, elevation}, point]).distance;
	return (units * scene.dimensions.distancePixels) / radius;
}

const offsetKey = ({i, j}) => `${i},${j}`;

// How far toward a space's corners its lit points are looked for, from its centre.
const CORNER_REACH = 0.9;

// The first of the space's centre and points near its corners the polygon holds, or undefined.
function litPointOfSpace(polygon, center, vertices) {
	if (polygon.contains(center.x, center.y)) {
		return center;
	}
	for (const vertex of vertices) {
		const x = center.x + (vertex.x - center.x) * CORNER_REACH;
		const y = center.y + (vertex.y - center.y) * CORNER_REACH;
		if (polygon.contains(x, y)) {
			return {x, y};
		}
	}
	return undefined;
}

// Snaps a coordinate for matching the corners neighbouring spaces share (hex corners differ in their last bits).
const cornerKey = (x, y) => `${Math.round(x * 64)},${Math.round(y * 64)}`;

// The outlines of the union of grid spaces (each wound positive): the edges no two spaces share, chained into loops. Clipper
// takes seconds to union many hexes, whose shared corners do not match exactly.
function outlinesOfSpaces(spacePaths) {
	const edges = new Map();
	for (const path of spacePaths) {
		const count = path.length / 2;
		for (let index = 0; index < count; index++) {
			const next = (index + 1) % count;
			const from = cornerKey(path[2 * index], path[2 * index + 1]);
			const to = cornerKey(path[2 * next], path[2 * next + 1]);
			const reverse = `${to}>${from}`;
			if (edges.has(reverse)) {
				edges.delete(reverse);
			} else {
				edges.set(`${from}>${to}`, {from, to, x: path[2 * index], y: path[2 * index + 1]});
			}
		}
	}
	const leaving = new Map();
	for (const edge of edges.values()) {
		leaving.set(edge.from, [...(leaving.get(edge.from) ?? []), edge]);
	}
	const outlines = [];
	for (const start of edges.values()) {
		if (start.used) {
			continue;
		}
		const outline = [];
		for (let edge = start; edge && !edge.used; edge = leaving.get(edge.to)?.find(other => !other.used)) {
			edge.used = true;
			outline.push(edge.x, edge.y);
		}
		if (outline.length >= 6) {
			outlines.push(outline);
		}
	}
	return outlines;
}

// Replaces the polygon's pieces with the union of its lit spaces (those it reaches into, within `radius`, the light's by
// default, from their centres at the height of the floor lit there) cut to its pieces; sets gridCells ({distance, points}
// each) and gridCellKeys. `from` is the source's position, its data's by default (a source volume has no source); `scene` the
// one whose grid it is on, the viewed one by default.
export function snapToGridSpaces(polygon, radius = polygon.config.source.radius, from = polygon.config.source.data, scene = canvas.scene) {
	polygon.gridCells = [];
	polygon.gridCellKeys = new Set();
	if (polygon.points.length < 6 || !(radius > 0)) {
		return;
	}
	const sourceElevation = from.elevation ?? 0;
	// core's contains reads the bounds, which compute sets only after _compute (this runs within it) and the cut can leave
	// stale
	polygon.bounds = polygonHoles.boundsWithIslands(polygon);
	const box = edgeGeometry.boundsOfFlatPaths([polygon.points, ...(polygon.islands ?? []).map(island => island.points)]);
	const grid = scene.grid;
	const [i0, j0, i1, j1] = grid.getOffsetRange({x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY});
	const cellPaths = [];
	for (let i = i0; i < i1; i++) {
		for (let j = j0; j < j1; j++) {
			const center = grid.getCenterPoint({i, j});
			const vertices = grid.getVertices({i, j});
			const litPoint = litPointOfSpace(polygon, center, vertices);
			if (!litPoint) {
				continue;
			}
			const elevation = floorElevationAt(polygon.floorDrops, litPoint.x, litPoint.y, sourceElevation, scene.dimensions.distancePixels);
			const distance = gridDistance(scene, from, {x: center.x, y: center.y, elevation}, radius);
			if (!(distance <= 1 + 1e-9)) {
				continue;
			}
			const points = clippers.withWinding(
				vertices.flatMap(vertex => [vertex.x, vertex.y]),
				1
			);
			polygon.gridCells.push({distance, points});
			polygon.gridCellKeys.add(offsetKey({i, j}));
			cellPaths.push(points);
		}
	}
	if (!cellPaths.length) {
		polygonHoles.setPieces(polygon, []);
		return;
	}
	const tree = clippers.clipTree(outlinesOfSpaces(cellPaths), polygonHoles.shapePaths(polygon), ClipperLib.ClipType.ctIntersection);
	polygonHoles.setPieces(polygon, tree ? cut.mainPieceFirst(cut.piecesFromClipperTree(tree), polygon.origin) : []);
}

// Lit (or darkened) when the point's space is one of the shape's, its centre at the point's height is in range, and the
// point is in the shape in plan and reached in 3D (the shape is flat: a roof's lit top covers the floor it shadows).
// How far above and below `from` (elevation units) the scene's grid measure keeps the space's centre within `radius`
// (pixels), going up from level with it: the half height of its column in a source volume (documents/source-volumes.js). Null
// when not even level with it. Core's measure is not monotonic between whole grid distances of height (for alternating
// diagonals it can leave the range and come back), so it is walked up in steps and the step it leaves in is halved: the
// column is the run of heights from level that stays in range.
export function spaceHalfHeight(scene, from, center, radius) {
	const units = radius / scene.dimensions.distancePixels;
	const elevation = from.elevation ?? 0;
	const isWithin = height =>
		scene.grid.measurePath([
			{x: from.x, y: from.y, elevation},
			{x: center.x, y: center.y, elevation: elevation + height}
		]).distance <=
		units + 1e-9;
	if (!isWithin(0)) {
		return null;
	}
	const step = scene.grid.distance / HEIGHT_STEPS_PER_DISTANCE;
	let low = 0;
	while (low + step <= units && isWithin(low + step)) {
		low += step;
	}
	let high = Math.min(low + step, units);
	if (high > low && isWithin(high)) {
		return high;
	}
	for (let halving = 0; halving < HALVINGS; halving++) {
		const middle = (low + high) / 2;
		[low, high] = isWithin(middle) ? [middle, high] : [low, middle];
	}
	return low;
}

// Steps of height per grid distance walking a column up, and halvings of the step it leaves the range in.
const HEIGHT_STEPS_PER_DISTANCE = 8;
const HALVINGS = 10;

// Undefined when the light or darkness is not drawn by spaces.
export function testGridPoint(source, point) {
	const shape = source.shape;
	if (!shape?.gridCellKeys || !isBySpaces(source)) {
		return undefined;
	}
	const offset = canvas.grid.getOffset(point);
	if (!shape.gridCellKeys.has(offsetKey(offset)) || !shape.contains(point.x, point.y)) {
		return false;
	}
	const center = canvas.grid.getCenterPoint(offset);
	const elevation = point.elevation ?? source.data.elevation ?? 0;
	return gridDistance(canvas.scene, source.data, {x: center.x, y: center.y, elevation}, source.radius) <= 1 + 1e-9 && light.isUnblockedFromSource(source, {...point, elevation});
}

// The Light by Grid Distance checkbox, under the light's radius. Attenuation and animation are left as set: the light ignores
// them (ignoreAttenuation, ignoreAnimation).
function addCheckbox(sheet, element, lightDataFormPrefix) {
	const name = `flags.f2e-grid-enhancements.${FLAG}`;
	// in the basic section, under the radius it lights by
	const radius = element.querySelector(`[name="${lightDataFormPrefix}.dim"]`)?.closest('.form-group');
	if (!radius || element.querySelector(`[name="${name}"]`)) {
		return;
	}
	const field = new foundry.data.fields.BooleanField({label: 'f2e-grid-enhancements.general.light.light-grid-distance', hint: 'f2e-grid-enhancements.general.light.light-grid-distance-hint'});
	// a prototype token's sheet has its token, not a document; placed tokens take its flags
	const group = field.toFormGroup({localize: true}, {name, value: !!(sheet.document ?? sheet.token)?.getFlag(constants.MODULE_ID, FLAG)});
	radius.after(group);
}

const snapsBySpaces = document => document?.documentName === 'AmbientLight' && !document.parent?.grid?.isGridless && !!document.getFlag(constants.MODULE_ID, FLAG);

// A space's centre for a dim radius of a half grid distance (2.5, 7.5 ft on a 5 ft grid: 1, 3, 5 spaces across on a square
// grid), else an intersection (5, 10 ft: 2, 4 across), so the radius falls between spaces rather than on their centres.
function spaceSnappedPoint(document, grid, point) {
	// a darkness's radius is the larger of the two
	const radius = document.config.negative ? Math.max(Math.abs(document.config.dim), Math.abs(document.config.bright)) : Math.abs(document.config.dim);
	const spaces = radius / grid.distance;
	const isHalf = Math.abs(spaces - Math.floor(spaces) - 0.5) < 1e-6;
	const M = CONST.GRID_SNAPPING_MODES;
	return grid.getSnappedPoint({x: point.x, y: point.y}, {mode: isHalf ? M.CENTER : M.VERTEX});
}

// A Light by Grid Distance light snaps only as spaceSnappedPoint does; core's lights snap to centres, corners and sides. Dragging moves the
// light's circle (ClientShapeData#move, through _getSnappedPoint); arrow keys and pasting go through
// AmbientLight#getSnappedPosition.
function snapCircleBySpaces(wrapped, shape, point) {
	return snapsBySpaces(shape.parent) ? spaceSnappedPoint(shape.parent, shape.grid, point) : wrapped(point);
}

function snapBySpaces(wrapped, light, position) {
	return snapsBySpaces(light.document) ? spaceSnappedPoint(light.document, canvas.grid, position ?? light.document) : wrapped(position);
}

// A Light by Grid Distance light draws each space at its centre's brightness, so it ignores attenuation between bright, dim
// and dark, on a gridless scene too.
function ignoreAttenuation(wrapped, source, shader) {
	wrapped(shader);
	if (hasGridDistance(source)) {
		shader.uniforms.attenuation = 0;
	}
}

// A Light by Grid Distance light or darkness draws each space at one brightness, so it ignores its animation, on a gridless
// scene too: the source takes none, its document keeps it.
function ignoreAnimation(wrapped, source, data) {
	if (hasGridDistance(source) && source.data.animation?.type) {
		source.data.animation = {...source.data.animation, type: null};
	}
	return wrapped(data);
}

// A darkness by spaces is as dark across every space it holds: core fades it across its padding, out to its shape's radius,
// which here is the sweep's.
const DARKNESS_BORDER = 0.9999;

function darknessToItsOutline(wrapped, source) {
	wrapped();
	const uniforms = source.layers.darkness?.shader?.uniforms;
	if (uniforms && isBySpaces(source)) {
		uniforms.borderDistance = DARKNESS_BORDER;
	}
}

export function install(markSourceChanged, markChanged) {
	patches.add('foundry.canvas.sources.PointDarknessSource.prototype._updateDarknessUniforms', darknessToItsOutline);
	patches.add('foundry.canvas.sources.BaseLightSource.prototype._initialize', ignoreAnimation);
	patches.add('foundry.canvas.sources.BaseLightSource.prototype._updateCommonUniforms', ignoreAttenuation);
	patches.add('foundry.data.BaseShapeData.TYPES.circle.prototype._getSnappedPoint', snapCircleBySpaces);
	patches.add('foundry.canvas.placeables.AmbientLight.prototype.getSnappedPosition', snapBySpaces);
	Hooks.on('renderAmbientLightConfig', (sheet, element) => addCheckbox(sheet, element, 'config'));
	Hooks.on('renderTokenConfig', (sheet, element) => addCheckbox(sheet, element, 'light'));
	Hooks.on('renderPrototypeTokenConfig', (sheet, element) => addCheckbox(sheet, element, 'light'));
	// the flag is no source data, so core keeps the shape: it is made again here, and so are the shapes it cuts (a darkness's
	// volume cuts the lights around it), within its reach either way
	const onUpdate = (document, changes) => {
		if (!foundry.utils.hasProperty(changes, `flags.f2e-grid-enhancements.${FLAG}`) && !foundry.utils.hasProperty(changes, `flags.f2e-grid-enhancements.-=${FLAG}`)) {
			return;
		}
		const source = document.documentName === 'Token' ? document.object?.light : document.object?.lightSource;
		if (source) {
			markSourceChanged(source);
			const reach = sweepRadius(Number.isFinite(source.radius) ? source.radius : 0, canvas.grid) + canvas.grid.size;
			markChanged([new PIXI.Rectangle(source.data.x - reach, source.data.y - reach, 2 * reach, 2 * reach)], {lighting: true, vision: true});
			// the attenuation uniform follows the flag (ignoreAttenuation)
			for (const layer of Object.values(source.layers ?? {})) {
				layer.reset = true;
			}
		}
	};
	Hooks.on('updateAmbientLight', onUpdate);
	Hooks.on('updateToken', onUpdate);
}
