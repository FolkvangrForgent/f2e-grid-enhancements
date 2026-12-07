// Draws the holes and islands of the shapes the polygon backend cuts (../raycast-polygon.js).

import * as loaders from '../../crate/loader.js';
import * as barrierDocuments from '../../documents/barriers.js';
import * as documentChanges from '../../documents/document-changes.js';
import * as workers from '../workers/index.js';
import * as mesh from './mesh.js';
import * as polygonHoles from './polygon-holes.js';
import * as shapeValidity from '../shape-validity.js';
import * as mode from '../mode.js';

// A wall or barrier region changing remakes the sources reaching it; a level changing remakes all.
const isDrawnBarrierBehavior = behavior => barrierDocuments.isDefineBarrier(behavior) || behavior.system instanceof foundry.data.regionBehaviors.DefineSurfaceRegionBehaviorType;

function reinitializeSourcesOnBarrierChanges() {
	const isOnViewedScene = scene => mode.isOn() && globalThis.canvas?.ready && scene === canvas.scene;
	Hooks.on('canvasReady', () => shapeValidity.rememberBarrierBounds(canvas.scene));
	documentChanges.listenToDocuments(({documentName, document, scene}) => {
		if (!isOnViewedScene(scene)) {
			return;
		}
		if (documentName === 'Level') {
			mode.reinitializeSources();
		} else if (documentName === 'Wall') {
			shapeValidity.markChanged(shapeValidity.barrierBounds(document), shapeValidity.EVERY_SENSE);
		}
	});
	documentChanges.listenToBarrierRegions(isDrawnBarrierBehavior, region => {
		if (isOnViewedScene(region.parent)) {
			shapeValidity.markChanged(shapeValidity.barrierBounds(region), shapeValidity.EVERY_SENSE);
		}
	});
}

export function install() {
	Hooks.once('init', () => {
		// on the main thread alone if the workers cannot start
		loaders.wasmReady.then(loaded => loaded && workers.startWorkers());
		polygonHoles.drawMasksWithHolesAndIslands();
		mesh.meshSourcesWithHolesAndIslands();
		reinitializeSourcesOnBarrierChanges();
	});
}
