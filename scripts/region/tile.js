// The Create Shapes from Controlled Tiles button in a region's Shapes tab: the controlled tiles' opaque areas, at an opacity
// threshold, added as shapes (trace.js). Unsaved form changes are kept, as core does.
import * as traces from './trace.js';

// the threshold last chosen, offered again
let lastThreshold = null;

export function install() {
	Hooks.on('renderRegionConfig', addCreateFromTilesButton);
}

function addCreateFromTilesButton(sheet, element) {
	if (!game.user.isGM || !sheet.isEditable) {
		return;
	}
	traces.addShapesButton(element, {
		className: 'f2e-grid-enhancements-shapes-from f2e-grid-enhancements-from-tiles',
		label: game.i18n.localize('f2e-grid-enhancements.general.region.tiles.create'),
		icon: 'fa-cubes',
		onClick: event => createShapesFromTiles(sheet, event)
	});
}

async function createShapesFromTiles(sheet, event) {
	event.preventDefault();
	event.stopPropagation();
	if (!canvas.ready || event.detail > 1) {
		return;
	}
	const tiles = canvas.tiles.controlled;
	if (!tiles.length) {
		if (canvas.tiles.active) {
			ui.notifications.error('f2e-grid-enhancements.general.region.tiles.none', {localize: true});
		} else {
			canvas.tiles.activate({tool: 'select'});
			ui.notifications.info('f2e-grid-enhancements.general.region.tiles.control', {localize: true});
		}
		return;
	}
	const options = await traces.askTracingOptions({
		title: 'f2e-grid-enhancements.general.region.tiles.create',
		icon: 'fa-solid fa-cubes',
		threshold: lastThreshold ?? (tiles[0].document.texture.alphaThreshold || 0.75),
		thresholdHint: game.i18n.localize('f2e-grid-enhancements.general.region.tiles.options.threshold-hint')
	});
	if (!options) {
		return;
	}
	lastThreshold = options.threshold;
	const shapes = tiles.flatMap(tile => (options.threshold > 0 ? (traces.imageShapes(traces.imageOf(tile.mesh), options) ?? []) : [rectangleShape(tile.document)]));
	if (!shapes.length) {
		ui.notifications.warn('f2e-grid-enhancements.general.region.tiles.empty', {localize: true});
		return;
	}
	await traces.addShapes(sheet, event, shapes);
}

// x and y are its anchor (the texture anchor, the centre by default), which it rotates around.
function rectangleShape(tile) {
	const {x, y, width, height, anchorX, anchorY, rotation} = tile.shape;
	return {type: 'rectangle', x, y, width, height, anchorX, anchorY, rotation, hole: false};
}
