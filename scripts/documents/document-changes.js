// Every create, update and delete of the documents the caches are built from, as a change:
//
//   documentName, event ('create', 'update' or 'delete'), document, changes (an update's),
//   scene: the document's scene (the scene itself for a scene update); null for an active effect, whose actor's tokens can be
//     on any scene
//   isDoorStateOnly: a wall update that changes nothing but its door's state
//   regionsTurnedOnOrOff: for a token update that hides or shows the token, the regions attached to it, which core makes
//     inactive or active without updating them

import {regionsAttachedTo} from './barriers.js';
import {sceneOf} from './levels.js';

const DOCUMENT_NAMES = ['Wall', 'Region', 'RegionBehavior', 'Level', 'Token', 'AmbientLight', 'AmbientSound', 'ActiveEffect'];
const WALL_FIELDS_OF_DOOR_STATE = new Set(['_id', 'ds']);
// attachment counts because a region attached to a hidden token is inactive.
const REGION_FIELDS_MOVING_BARRIERS = new Set(['shapes', 'elevation', 'levels', 'hidden', 'attachment']);

const listeners = [];

export function listenToDocuments(listener) {
	listeners.push(listener);
}

export function install() {
	Hooks.once('init', () => {
		for (const event of ['create', 'update', 'delete']) {
			for (const documentName of DOCUMENT_NAMES) {
				Hooks.on(`${event}${documentName}`, (document, changes) => notify(classify(documentName, event, document, event === 'update' ? changes : undefined)));
			}
		}
		Hooks.on('updateScene', (scene, changes) => notify({documentName: 'Scene', event: 'update', document: scene, scene, changes, isDoorStateOnly: false, regionsTurnedOnOrOff: []}));
	});
}

function classify(documentName, event, document, changes) {
	const scene = documentName === 'ActiveEffect' ? null : sceneOf(document);
	const isDoorStateOnly = documentName === 'Wall' && event === 'update' && Object.keys(changes).every(key => WALL_FIELDS_OF_DOOR_STATE.has(key));
	const regionsTurnedOnOrOff = documentName === 'Token' && event === 'update' && 'hidden' in changes ? regionsAttachedTo(document) : [];
	return {documentName, event, document, changes, scene, isDoorStateOnly, regionsTurnedOnOrOff};
}

function notify(change) {
	for (const listener of listeners) listener(change);
}

// When a region with a barrier behavior changes where its barriers are or what they do, its token being hidden or shown included.
export function listenToBarrierRegions(isBarrierBehavior, onRegionChanged) {
	listenToDocuments(({documentName, event, document, changes, regionsTurnedOnOrOff}) => {
		if (documentName === 'RegionBehavior') {
			if (isBarrierBehavior(document)) onRegionChanged(document.parent);
		} else if (documentName === 'Region') {
			if (!document.behaviors.some(isBarrierBehavior)) return;
			if (event !== 'update' || Object.keys(changes).some(key => REGION_FIELDS_MOVING_BARRIERS.has(key))) onRegionChanged(document);
		} else {
			for (const region of regionsTurnedOnOrOff) if (region.behaviors.some(isBarrierBehavior)) onRegionChanged(region);
		}
	});
}
