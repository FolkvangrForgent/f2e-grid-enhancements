// Each scene's walls, regions and tokens, uploaded to the WebAssembly scene store (wasm/src/scene/), which the raycast and
// the floor lighting work on. Uploads happen lazily, when something asks for the scene's index after a change: the static
// part (walls, regions, their roofs, barriers and surfaces) on any change to it, the tokens when one moves, and a door's
// state in place when it opens or closes. Documents are numbered per scene; results name them by number (`documents`).

import {listenToDocuments} from '../documents/document-changes.js';
import {sceneOf} from '../documents/levels.js';
import {callWasm} from './loader.js';
import {uploadStatic, uploadTokens} from './scene-upload.js';

const indexesByScene = new WeakMap();

// scope: 'all', 'static' (walls, regions, levels), 'tokens', or 'door' (a door's state, which is set in the store in place, so
// only what was worked out from the old state goes).
function invalidate(scene, scope = 'all') {
	const index = indexesByScene.get(scene);
	if (!index) return;
	// the visualizer's floors depend on everything but tokens
	if (scope !== 'tokens') index.generation++;
	if (scope === 'door') return;
	if (scope !== 'tokens') index.staticStale = true;
	if (scope !== 'static') index.tokensStale = true;
}

const TOKEN_FIELDS_INDEXED = new Set(['x', 'y', 'elevation', 'width', 'height', 'depth', 'shape', 'level']);
const SCENE_FIELDS_INDEXED = new Set(['grid', 'levels']);

// A door's state is set in the store in place, so opening, closing or locking one needs no upload of the scene.
function setDoorState(wall) {
	const index = indexesByScene.get(sceneOf(wall));
	const primitive = index?.doorPrimitiveByWall.get(wall);
	if (index && !index.staticStale && primitive !== undefined) callWasm(exports => exports.scene_set_door_open(index.slot, primitive, !!wall.isOpen));
}

function invalidateOnDocumentChange({documentName, event, document, changes, scene, isDoorStateOnly, regionsTurnedOnOrOff}) {
	switch (documentName) {
		case 'Wall':
		case 'Region':
		case 'RegionBehavior':
		case 'Level':
			if (isDoorStateOnly) setDoorState(document);
			invalidate(scene, isDoorStateOnly ? 'door' : 'static');
			return;
		case 'Token':
			if (regionsTurnedOnOrOff.length) invalidate(scene, 'static');
			if (event === 'update' && !Object.keys(changes).some(key => TOKEN_FIELDS_INDEXED.has(key))) return;
			invalidate(scene, 'tokens');
			return;
		case 'Scene':
			if (Object.keys(changes).some(key => SCENE_FIELDS_INDEXED.has(key))) invalidate(scene);
	}
}

function freeDeletedScenesAndRefreshOnViewing() {
	Hooks.on('deleteScene', scene => {
		const index = indexesByScene.get(scene);
		if (index) callWasm(exports => exports.scene_free(index.slot));
		indexesByScene.delete(scene);
	});
	Hooks.on('canvasReady', () => invalidate(canvas.scene));
}

// Uploads whatever changed. Throws while the WebAssembly module is not loaded.
export function getSceneIndex(scene) {
	let index = indexesByScene.get(scene);
	if (!index) {
		index = {slot: callWasm(exports => exports.scene_create()), staticStale: true, tokensStale: true, generation: 0, documents: [], documentIds: new Map(), staticDocumentCount: 0};
		indexesByScene.set(scene, index);
	}
	if (index.staticStale) {
		uploadStatic(scene, index);
		index.staticStale = false;
		index.tokensStale = true;
	}
	if (index.tokensStale) {
		uploadTokens(scene, index);
		index.tokensStale = false;
	}
	return index;
}

export function install() {
	listenToDocuments(invalidateOnDocumentChange);
	Hooks.once('init', freeDeletedScenesAndRefreshOnViewing);
}
