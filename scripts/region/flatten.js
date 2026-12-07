// The Reshape Shapes button: a region's shapes replaced by polygons covering the same area, written in nesting order
// (outlines, their holes, islands in those) since core builds a region from its shapes in order. Its window can also grow or
// shrink them by a shape (by default the one the scene's grid measures distance by, see gridShapeOf), and simplify them or
// smooth their corners; with every option at 0 it only merges them.

import * as clippers from '../geometry/clipper.js';
import * as simplify from '../geometry/simplify.js';
import * as previews from './preview.js';

const optionKey = key => `f2e-grid-enhancements.general.region.reshape.${key}`;
const localizeOption = key => game.i18n.localize(optionKey(key));

export function install() {
	Hooks.on('renderRegionConfig', addReshapeButton);
}

function addReshapeButton(sheet, element) {
	const controls = element.querySelector('section[data-tab="shapes"] > header .region-element-controls');
	if (!controls || !sheet.isEditable || controls.querySelector('.f2e-grid-enhancements-reshape')) {
		return;
	}
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'ui-control icon fa-solid fa-object-group f2e-grid-enhancements-reshape';
	button.dataset.tooltip = '';
	button.ariaLabel = localizeOption('title');
	button.addEventListener('click', () => reshapeShapes(sheet.document));
	controls.prepend(button);
}

const selectOptions = (choices, chosen, labelKey) => choices.map(choice => `<option value="${choice}"${choice === chosen ? ' selected' : ''}>${localizeOption(labelKey(choice))}</option>`).join('');

// [Grow/Shrink] [shape] [distance] px, the choices standing in for the label.
const growGroup = shape =>
	`<div class="form-group"><div class="form-fields"><select name="direction">${selectOptions(['grow', 'shrink'], 'grow', choice => `direction-${choice}`)}</select><select name="shape" aria-label="${game.i18n.localize('SHAPE.label')}">${selectOptions(SHAPES, shape, choice => `shape-${choice}`)}</select><input type="number" name="distance" value="0" step="any" min="0"><span class="units">${localizeOption('pixels')}</span></div></div>`;

// [Simplify/Smooth] [distance] px.
const tidyGroup = () =>
	`<div class="form-group"><div class="form-fields"><select name="tidying">${selectOptions(['simplify', 'smooth'], 'simplify', choice => `tidying-${choice}`)}</select><input type="number" name="tidyDistance" value="0" step="any" min="0"><span class="units">${localizeOption('pixels')}</span></div></div>`;

// The options from the window's fields (as submitted, or read from its form for the preview).
function optionsFrom(fields, grid) {
	const number = value => (Number.isFinite(Number(value)) ? Number(value) : 0);
	const distance = Math.max(0, number(fields.distance));
	const tidyDistance = Math.max(0, number(fields.tidyDistance));
	return {
		grid,
		grow: fields.direction === 'shrink' ? -distance : distance,
		shape: SHAPES.includes(fields.shape) ? fields.shape : gridShapeOf(grid),
		simplify: fields.tidying === 'smooth' ? 0 : tidyDistance,
		smooth: fields.tidying === 'smooth' ? tidyDistance : 0
	};
}

// Offered at 0, with the grid's shape, previewed as it changes.
async function askReshapeOptions(region) {
	const grid = region.parent.grid;
	const preview = new previews.ShapesPreview(region.parent, fields => reshapedShapes(region.shapes, optionsFrom(fields, grid)));
	try {
		const options = await foundry.applications.api.DialogV2.input({
			window: {title: optionKey('title'), icon: 'fa-solid fa-object-group'},
			content: [growGroup(gridShapeOf(grid)), tidyGroup()].join(''),
			ok: {label: optionKey('apply'), icon: 'fa-solid fa-object-group'},
			render: (_event, dialog) => preview.watch(dialog.element)
		});
		return options ? optionsFrom(options, grid) : null;
	} finally {
		preview.destroy();
	}
}

// Every shape, a single one included, becomes polygons (a circle or other curved shape at the resolution core draws it with).
async function reshapeShapes(region) {
	const {shapes} = region;
	if (!shapes.length) {
		return;
	}
	const options = await askReshapeOptions(region);
	if (!options) {
		return;
	}
	await region.update({shapes: reshapedShapes(shapes, options)});
}

// The area the shapes cover, in Clipper paths: runs of solids added and runs of holes cut away, in order.
function coveredArea(shapes) {
	let index = shapes.findIndex(shape => !shape.hole);
	if (index < 0) {
		return [];
	}
	let area = [];
	while (index < shapes.length) {
		const isHole = shapes[index].hole;
		const paths = [];
		while (index < shapes.length && shapes[index].hole === isHole) {
			paths.push(...shapes[index++].clipperPaths);
		}
		area = clippers.clip(area, paths, isHole ? ClipperLib.ClipType.ctDifference : ClipperLib.ClipType.ctUnion, []);
	}
	return area;
}

const SHAPES = ['circle', 'square', 'octagon', 'diamond', 'hexagon'];

// The points within a distance of a point as the grid measures it: a circle gridless or with exact diagonals, a square for
// diagonals costing 1, an octagon for diagonals costing 1.5 or alternating 1 and 2 (their average), a diamond for no
// diagonals, and a hexagon on hex grids.
function gridShapeOf(grid) {
	if (grid.isHexagonal) {
		return 'hexagon';
	}
	if (grid.isGridless) {
		return 'circle';
	}
	const {EQUIDISTANT, APPROXIMATE, RECTILINEAR, ALTERNATING_1, ALTERNATING_2, ILLEGAL} = CONST.GRID_DIAGONALS;
	return {[EQUIDISTANT]: 'square', [APPROXIMATE]: 'octagon', [ALTERNATING_1]: 'octagon', [ALTERNATING_2]: 'octagon', [RECTILINEAR]: 'diamond', [ILLEGAL]: 'diamond'}[grid.diagonals] ?? 'circle';
}

// The shape reaching `radius` pixels along the axes, in Clipper units, or null for a circle. A hexagon's corners point along
// the moves to neighbouring spaces on a hex grid (up and down on column grids), and left and right elsewhere.
function shapeCorners(shape, radius, grid) {
	const r = radius * CONST.CLIPPER_SCALING_FACTOR;
	const point = (x, y) => new ClipperLib.IntPoint(Math.round(x * r), Math.round(y * r));
	const aroundAt = (count, startAngle) => Array.from({length: count}, (_, index) => point(Math.cos(startAngle + (2 * Math.PI * index) / count), Math.sin(startAngle + (2 * Math.PI * index) / count)));
	switch (shape) {
		case 'square':
			return [point(1, 1), point(-1, 1), point(-1, -1), point(1, -1)];
		case 'octagon':
			// a diagonal step of 1 costs 1.5
			return [point(1, 0), point(2 / 3, 2 / 3), point(0, 1), point(-2 / 3, 2 / 3), point(-1, 0), point(-2 / 3, -2 / 3), point(0, -1), point(2 / 3, -2 / 3)];
		case 'diamond':
			return aroundAt(4, 0);
		case 'hexagon':
			return aroundAt(6, grid.isHexagonal && grid.columns ? Math.PI / 6 : 0);
		default:
			return null;
	}
}

// The points within the kernel of an outline or hole: every edge swept by the kernel, and the kernel at every corner (alone,
// the sweeps miss the middle of a kernel larger than the edges around it).
function bandAround(paths, kernel) {
	const pieces = [];
	for (const path of paths) {
		pieces.push(...ClipperLib.Clipper.Minkowski(kernel, path, true, true));
		for (const corner of path) {
			pieces.push(ClipperLib.Clipper.TranslatePath(kernel, corner));
		}
	}
	return clippers.clip(pieces, [], ClipperLib.ClipType.ctUnion, []);
}

// Outlines move out by distance pixels (in when negative), holes the other way: growing adds the points within the shape of the
// area, and shrinking takes away those within it of the outside.
function offsetArea(paths, distance, shape, grid) {
	if (!distance || !paths.length) {
		return paths;
	}
	const kernel = shapeCorners(shape, Math.abs(distance), grid);
	if (!kernel) {
		// round joins are the circle's sum exactly, to a quarter pixel
		const offsetter = new ClipperLib.ClipperOffset(2, 0.25 * CONST.CLIPPER_SCALING_FACTOR);
		offsetter.AddPaths(paths, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
		const solution = new ClipperLib.Paths();
		offsetter.Execute(solution, distance * CONST.CLIPPER_SCALING_FACTOR);
		return solution;
	}
	return clippers.clip(paths, bandAround(paths, kernel), distance > 0 ? ClipperLib.ClipType.ctUnion : ClipperLib.ClipType.ctDifference, []);
}

// Douglas-Peucker (geometry/simplify.js), split at the first corner and the one farthest from it.
function simplifiedPath(path, tolerance) {
	if (path.length < 4) {
		return path;
	}
	const corners = path.map(point => [point.X, point.Y]);
	let farthest = 0;
	let farthestDistance = -1;
	for (let index = 1; index < corners.length; index++) {
		const distance = (corners[index][0] - corners[0][0]) ** 2 + (corners[index][1] - corners[0][1]) ** 2;
		if (distance > farthestDistance) {
			farthestDistance = distance;
			farthest = index;
		}
	}
	const kept = simplify.ringCornersKept(corners, tolerance * CONST.CLIPPER_SCALING_FACTOR, 0, farthest);
	return path.filter((point, index) => kept.has(index));
}

// Merged, then grown by `grow` pixels by the shape, then corners within `simplify` pixels of the outline dropped, or every
// corner rounded to a radius of `smooth` pixels: outer ones by shrinking by a circle and growing back, inner ones by growing
// and shrinking back (parts and gaps narrower than twice the radius go with them).
function reshapedShapes(shapes, {grid, grow = 0, shape = gridShapeOf(grid), simplify: tolerance = 0, smooth = 0}) {
	let area = offsetArea(coveredArea(shapes), grow, shape, grid);
	if (smooth > 0) {
		area = offsetArea(offsetArea(offsetArea(area, -smooth, 'circle', grid), 2 * smooth, 'circle', grid), -smooth, 'circle', grid);
	}
	if (tolerance > 0) {
		area = area.map(path => simplifiedPath(path, tolerance)).filter(path => path.length >= 3);
	}
	const tree = clippers.clip(area, [], ClipperLib.ClipType.ctUnion, new ClipperLib.PolyTree());
	return polyTreeShapes(tree);
}

// In nesting order: even depths as solids, odd depths as holes. Outlines smaller than minimumAreaSquarePixels are left out with
// everything inside them.
export function polyTreeShapes(tree, {holes = true, minimumArea: minimumAreaSquarePixels = 0} = {}) {
	// Clipper's areas are in its own units: CLIPPER_SCALING_FACTOR squared to a square pixel
	const minimumClipperArea = minimumAreaSquarePixels * CONST.CLIPPER_SCALING_FACTOR ** 2;
	const contoursByDepth = [];
	const collect = (node, nestingDepth) => {
		for (const child of node.Childs()) {
			const contour = child.Contour();
			if (Math.abs(ClipperLib.Clipper.Area(contour)) < minimumClipperArea) {
				continue;
			}
			(contoursByDepth[nestingDepth] ??= []).push(contour);
			if (holes) {
				collect(child, nestingDepth + 1);
			}
		}
	};
	collect(tree, 0);
	return contoursByDepth.flatMap((contours, nestingDepth) =>
		contours.map(contour => ({
			type: 'polygon',
			points: clippers.fromClipperPath(contour),
			hole: nestingDepth % 2 === 1
		}))
	);
}
