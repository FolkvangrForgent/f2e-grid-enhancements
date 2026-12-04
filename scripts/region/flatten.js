// The Flatten Shapes button in a region's window: its shapes replaced by polygons covering the same area.
// Core builds a region from its shapes in order (runs of solid shapes unioned in, runs of holes cut out, holes before the
// first solid ignored), so the result is written in nesting order: outlines as solids, their holes, islands inside those
// holes, and so on, which core builds back into exactly the same area. Wall restriction is applied by core on top, so it is
// left out here.

import * as clippers from '../geometry/clipper.js';

export function install() {
	Hooks.on('renderRegionConfig', addFlattenButton);
}

function addFlattenButton(sheet, element) {
	const controls = element.querySelector('section[data-tab="shapes"] > header .region-element-controls');
	if (!controls || !sheet.isEditable || controls.querySelector('.f2e-grid-enhancements-flatten')) {
		return;
	}
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'ui-control icon fa-solid fa-object-group f2e-grid-enhancements-flatten';
	button.dataset.tooltip = '';
	button.ariaLabel = game.i18n.localize('f2e-grid-enhancements.general.region.flatten');
	button.addEventListener('click', () => flattenShapes(sheet.document));
	controls.prepend(button);
}

// Every shape, a single one included, becomes polygons (a circle or other curved shape at the resolution core draws it with).
async function flattenShapes(region) {
	const {shapes} = region;
	if (shapes.length) {
		await region.update({shapes: flattenedShapes(shapes)});
	}
}

function flattenedShapes(shapes) {
	let index = shapes.findIndex(shape => !shape.hole);
	if (index < 0) {
		return [];
	}
	let accumulatedArea = [];
	const tree = new ClipperLib.PolyTree();
	while (index < shapes.length) {
		const isHole = shapes[index].hole;
		const paths = [];
		while (index < shapes.length && shapes[index].hole === isHole) {
			paths.push(...shapes[index++].clipperPaths);
		}
		const clipType = isHole ? ClipperLib.ClipType.ctDifference : ClipperLib.ClipType.ctUnion;
		// the last run writes the tree
		accumulatedArea = clippers.clip(accumulatedArea, paths, clipType, index < shapes.length ? [] : tree);
	}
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
