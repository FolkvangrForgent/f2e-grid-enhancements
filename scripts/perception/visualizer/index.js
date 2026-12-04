// The visualizer draws sources from barriers in 3D: their shapes come from the polygon backend (../raycast-polygon.js),
// with holes and islands that masks and meshes draw here.

import * as loaders from '../../crate/loader.js';
import * as barrierDocuments from '../../documents/barriers.js';
import * as documentChanges from '../../documents/document-changes.js';
import * as workers from '../floors/workers.js';
import * as mesh from './mesh.js';
import * as polygonHoles from './polygon-holes.js';
import * as barrierRedraw from '../barrier-redraw.js';
import * as mode from '../mode.js';

// Sources are drawn from walls, regions and levels, so their shapes are made again when those change in ways core does not
// already redraw for: a wall's height, a level, and regions with barriers (core's surfaces or Define Barriers) changing where
// they are or what they do. Other regions draw nothing. A wall or region redraws only the sources reaching it; a level, all.
const isDrawnBarrierBehavior = behavior => barrierDocuments.isDefineBarrier(behavior) || behavior.system instanceof foundry.data.regionBehaviors.DefineSurfaceRegionBehaviorType;
const EVERY_SENSE = {lighting: true, vision: true, sounds: true};

function reinitializeSourcesOnBarrierChanges() {
	const isOnViewedScene = scene => mode.isOn() && globalThis.canvas?.ready && scene === canvas.scene;
	Hooks.on('canvasReady', () => barrierRedraw.rememberRegionBounds(canvas.scene));
	documentChanges.listenToDocuments(({documentName, event, document, scene, changes}) => {
		if (!isOnViewedScene(scene)) {
			return;
		}
		if (documentName === 'Level') {
			mode.reinitializeSources();
		} else if (documentName === 'Wall' && event === 'update' && foundry.utils.hasProperty(changes, 'flags.f2e-grid-enhancements')) {
			barrierRedraw.redrawSourcesNear([barrierRedraw.wallBounds(document)], EVERY_SENSE);
		}
	});
	documentChanges.listenToBarrierRegions(isDrawnBarrierBehavior, region => {
		if (isOnViewedScene(region.parent)) {
			barrierRedraw.redrawSourcesNear(barrierRedraw.regionBounds(region), EVERY_SENSE);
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
		polygonHoles.addEdgesForHolesAndIslands();
		polygonHoles.drawMasksWithHolesAndIslands();
		mesh.meshSourcesWithHolesAndIslands();
		reinitializeSourcesOnBarrierChanges();
	});
}
