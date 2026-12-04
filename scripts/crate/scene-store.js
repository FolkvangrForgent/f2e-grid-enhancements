// Each scene's walls, regions and tokens, uploaded to the WebAssembly scene store (wasm/src/scene/), which the raycast and
// the floor lighting work on. Uploads happen lazily, when something asks for the scene's index after a change: the static
// part (walls, regions, their roofs, barriers and surfaces) on any change to it, the tokens when one moves, and a door's
// state in place when it opens or closes. Documents are numbered per scene; results name them by number (`documents`).

import * as documentChanges from '../documents/document-changes.js';
import * as levelDocuments from '../documents/levels.js';
import * as loaders from './loader.js';
import * as sceneUpload from './scene-upload.js';

const indexesByScene = new WeakMap();

// A door's state is set in the store in place, so opening, closing or locking one needs no upload of the scene.
export function setDoorState(wall) {
	const index = indexesByScene.get(levelDocuments.sceneOf(wall));
	const primitive = index?.doorPrimitiveByWall.get(wall);
	if (index && index.geometryGeneration === documentChanges.generation(levelDocuments.sceneOf(wall), 'geometry') && primitive !== undefined) {
		loaders.callWasm(exports => exports.scene_set_door_open(index.slot, primitive, !!wall.isOpen));
	}
}

// Uploads whatever changed. Throws while the WebAssembly module is not loaded.
export function getSceneIndex(scene) {
	let index = indexesByScene.get(scene);
	if (!index) {
		index = {slot: loaders.callWasm(exports => exports.scene_create()), geometryGeneration: -1, tokensGeneration: -1, documents: [], documentIds: new Map(), staticDocumentCount: 0};
		indexesByScene.set(scene, index);
	}
	const geometryGeneration = documentChanges.generation(scene, 'geometry');
	const tokensGeneration = documentChanges.generation(scene, 'tokens');
	if (index.geometryGeneration !== geometryGeneration) {
		sceneUpload.uploadStatic(scene, index);
		index.geometryGeneration = geometryGeneration;
		index.tokensGeneration = -1;
	}
	if (index.tokensGeneration !== tokensGeneration) {
		sceneUpload.uploadTokens(scene, index);
		index.tokensGeneration = tokensGeneration;
	}
	return index;
}

// Frees a deleted scene's store.
export function freeScene(scene) {
	const index = indexesByScene.get(scene);
	if (index) {
		loaders.callWasm(exports => exports.scene_free(index.slot));
	}
	indexesByScene.delete(scene);
}
