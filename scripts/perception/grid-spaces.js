// Lights drawn by grid spaces (the light's Grid Spaces option, a flag on its ambient light or token): a space is lit when the
// light's shape (walls, floors and darkness cutting it as for any light) holds its centre and its centre is within the light's
// radius by the grid's own measure, elevation included. The light's shape becomes the union of its lit spaces, so on a hex
// grid a light is a hexagon of hexes, and on a square grid it follows the diagonal rule. Each space is drawn as bright as its
// centre (visualizer/mesh.js passes the spaces to the mesher, which gives each space's vertices its distance for the shaders), and a
// point is lit when its space is (perception/sources.js). Gridless scenes, and lights with an animation (whose patterns are
// drawn in plan, across the spaces), draw such lights as any other.

import * as clippers from '../geometry/clipper.js';
import * as cut from './visualizer/cut.js';
import * as polygonHoles from './visualizer/polygon-holes.js';

export const FLAG = 'light-grid-spaces';

// A grid's circle reaches past the Euclidean one by at most this (a square grid's corner with equidistant diagonals), so such a
// light is swept, and its floors cut, this much farther, and its spaces then kept by their grid distance.
export const GRID_REACH = Math.SQRT2;

// The document a light source is drawn for: its placeable's, or a replica's (perception/source-replicas.js).
export const documentOf = source => source?.object?.document ?? source?.f2eDocument ?? null;

export function isGridLight(source) {
	if (source?.constructor?.sourceType !== 'light' || !globalThis.canvas?.grid || canvas.grid.isGridless || source.data?.animation?.type) {
		return false;
	}
	return !!documentOf(source)?.getFlag('f2e-grid-enhancements', FLAG);
}

// The floor's elevation under a point, from the lit floors' drops below the light (crate/floors-codec.js floorDropsOf); the
// light's own when unknown (3D mode off: distances in plan then, as core measures a light).
function floorElevationAt(floorDrops, x, y, sourceElevation) {
	if (!floorDrops?.length) {
		return sourceElevation;
	}
	let offset = 1;
	for (let floor = 0; floor < floorDrops[0]; floor++) {
		const [d, dx, dy] = [floorDrops[offset], floorDrops[offset + 1], floorDrops[offset + 2]];
		offset += 3;
		const pathCount = floorDrops[offset++];
		let inside = false;
		for (let path = 0; path < pathCount; path++) {
			const pointCount = floorDrops[offset++];
			for (let index = 0, previous = pointCount - 1; index < pointCount; previous = index++) {
				const [ax, ay] = [floorDrops[offset + 2 * index], floorDrops[offset + 2 * index + 1]];
				const [bx, by] = [floorDrops[offset + 2 * previous], floorDrops[offset + 2 * previous + 1]];
				if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) {
					inside = !inside;
				}
			}
			offset += 2 * pointCount;
		}
		if (inside) {
			return sourceElevation - (d + dx * x + dy * y) / canvas.dimensions.distancePixels;
		}
	}
	return sourceElevation;
}

// The grid distance from the light to a point, in the light's radius.
export function gridDistance(source, point) {
	const {x, y, elevation = 0} = source.data;
	const units = canvas.grid.measurePath([{x, y, elevation}, point]).distance;
	return (units * canvas.dimensions.distancePixels) / source.radius;
}

const offsetKey = ({i, j}) => `${i},${j}`;

// Replaces the polygon's pieces with the union of its lit spaces; sets gridCells ({distance, points} each) and gridCellKeys.
export function snapToGridSpaces(polygon) {
	const source = polygon.config.source;
	polygon.gridCells = [];
	polygon.gridCellKeys = new Set();
	if (polygon.points.length < 6 || !(source.radius > 0)) {
		return;
	}
	const sourceElevation = source.data.elevation ?? 0;
	const box = polygonHoles.boundingBox([polygon.points, ...(polygon.islands ?? []).map(island => island.points)].flat(), 0);
	const [i0, j0, i1, j1] = canvas.grid.getOffsetRange({x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY});
	const cellPaths = [];
	for (let i = i0; i < i1; i++) {
		for (let j = j0; j < j1; j++) {
			const center = canvas.grid.getCenterPoint({i, j});
			if (!polygon.contains(center.x, center.y)) {
				continue;
			}
			const elevation = floorElevationAt(polygon.floorDrops, center.x, center.y, sourceElevation);
			const distance = gridDistance(source, {x: center.x, y: center.y, elevation});
			if (!(distance <= 1 + 1e-9)) {
				continue;
			}
			const points = clippers.withWinding(
				canvas.grid.getVertices({i, j}).flatMap(vertex => [vertex.x, vertex.y]),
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
	const tree = clippers.clipTree(cellPaths, [], ClipperLib.ClipType.ctUnion);
	polygonHoles.setPieces(polygon, tree ? cut.mainPieceFirst(cut.piecesFromClipperTree(tree), polygon.origin) : []);
}

// Whether the point's space is one of the light's lit spaces, with the point's own height within the light's radius by the
// grid's measure; undefined when the light is not drawn by spaces.
export function testGridPoint(source, point) {
	const shape = source.shape;
	if (!shape?.gridCellKeys) {
		return undefined;
	}
	const offset = canvas.grid.getOffset(point);
	if (!shape.gridCellKeys.has(offsetKey(offset))) {
		return false;
	}
	const center = canvas.grid.getCenterPoint(offset);
	return gridDistance(source, {x: center.x, y: center.y, elevation: point.elevation ?? source.data.elevation ?? 0}) <= 1 + 1e-9;
}

// The Grid Spaces checkbox, after the light's attenuation in its ambient light's or token's sheet, greyed out and disabled
// while it would have no effect: an animation chosen, or the scene gridless. prefix: where the light's data is in the form
// (config for an ambient light, light for a token).
function addCheckbox(sheet, element, prefix) {
	const name = `flags.f2e-grid-enhancements.${FLAG}`;
	const attenuation = element.querySelector(`[name="${prefix}.attenuation"]`)?.closest('.form-group');
	if (!attenuation || element.querySelector(`[name="${name}"]`)) {
		return;
	}
	const field = new foundry.data.fields.BooleanField({label: 'f2e-grid-enhancements.general.light.grid-spaces', hint: 'f2e-grid-enhancements.general.light.grid-spaces-hint'});
	const group = field.toFormGroup({localize: true}, {name, value: !!sheet.document.getFlag('f2e-grid-enhancements', FLAG)});
	attenuation.after(group);
	const checkbox = group.querySelector(`[name="${name}"]`);
	const animation = element.querySelector(`[name="${prefix}.animation.type"]`);
	// a prototype token has no scene: only its animation counts
	const scene = sheet.document.documentName === 'Token' || sheet.document.documentName === 'AmbientLight' ? sheet.document.parent : null;
	const isGridless = scene ? scene.grid.type === CONST.GRID_TYPES.GRIDLESS : false;
	const reason = document.createElement('p');
	reason.className = 'hint';
	group.append(reason);
	const update = () => {
		const why = isGridless ? 'gridless' : animation?.value ? 'animated' : null;
		checkbox.disabled = !!why;
		group.classList.toggle('disabled', !!why);
		group.style.opacity = why ? '0.5' : '';
		reason.hidden = !why;
		reason.textContent = why ? game.i18n.localize(`f2e-grid-enhancements.general.light.grid-spaces-${why}`) : '';
	};
	animation?.addEventListener('change', update);
	update();
}

export function install(markSourceChanged) {
	Hooks.on('renderAmbientLightConfig', (sheet, element) => addCheckbox(sheet, element, 'config'));
	Hooks.on('renderTokenConfig', (sheet, element) => addCheckbox(sheet, element, 'light'));
	Hooks.on('renderPrototypeTokenConfig', (sheet, element) => addCheckbox(sheet, element, 'light'));
	// the flag is no source data, so core keeps the shape: it is made again here
	const onUpdate = (document, changes) => {
		if (!foundry.utils.hasProperty(changes, `flags.f2e-grid-enhancements.${FLAG}`) && !foundry.utils.hasProperty(changes, `flags.f2e-grid-enhancements.-=${FLAG}`)) {
			return;
		}
		const source = document.documentName === 'Token' ? document.object?.light : document.object?.lightSource;
		if (source) {
			markSourceChanged(source);
		}
	};
	Hooks.on('updateAmbientLight', onUpdate);
	Hooks.on('updateToken', onUpdate);
}
