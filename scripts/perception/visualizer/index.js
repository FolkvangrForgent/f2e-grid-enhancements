// The visualizer draws sources from barriers in 3D: their shapes come from the polygon backend (../raycast-polygon.js),
// with holes and islands that masks and meshes draw here.

import * as loaders from '../../crate/loader.js';
import * as barrierDocuments from '../../documents/barriers.js';
import * as documentChanges from '../../documents/document-changes.js';
import * as workers from '../floors/workers.js';
import * as mesh from './mesh.js';
import * as polygonHoles from './polygon-holes.js';
import * as shapeValidity from '../shape-validity.js';
import * as mode from '../mode.js';

// Sources are drawn from walls, regions and levels, so their shapes are made again when those change: a wall (its place,
// its door, what it restricts, its height), a level, and regions with barriers (core's surfaces or Define Barriers) changing
// where they are or what they do. Other regions draw nothing. A wall or region has only the sources reaching it made again
// (shape-validity.js); a level, all.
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
		loaders.wasmReady
			.then(loaded => loaded && workers.startFloorsWorkers())
			.then(started => {
				workers.floorsWasm.workers = !!started;
			});
		polygonHoles.drawMasksWithHolesAndIslands();
		mesh.meshSourcesWithHolesAndIslands();
		reinitializeSourcesOnBarrierChanges();
	});
}
