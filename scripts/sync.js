// Keeps the module's caches in step with Foundry: every hook and patch that tells documents/document-changes.js what changed
// is here, so documents/, crate/, geometry/, raycast.js and distance.js register nothing and can be imported anywhere
// without Foundry running.

import * as sceneStore from './crate/scene-store.js';
import * as documentChanges from './documents/document-changes.js';

const SOURCE_TYPES = new Set(['light', 'darkness', 'sound']);

function recordDocumentChanges() {
	for (const event of ['create', 'update', 'delete']) {
		for (const documentName of documentChanges.DOCUMENT_NAMES) {
			Hooks.on(`${event}${documentName}`, (document, changes) => documentChanges.record(documentName, event, document, changes));
		}
	}
	Hooks.on('updateScene', (scene, changes) => documentChanges.record('Scene', 'update', scene, changes));
}

// Catches what changes a source without a document update (a darkness transition, a system deriving a token's light).
export function recordSourceInitialization(source) {
	// a token's sources are initialized every frame it animates; what is read from it (its destination) does not change then
	if (SOURCE_TYPES.has(source.constructor.sourceType) && canvas?.scene && !source.object?.animationContexts?.size) {
		documentChanges.bump(canvas.scene, 'sources');
	}
}

function keepSceneStores() {
	// a door's state is set in the store in place, with no upload of the scene
	documentChanges.listenToDocuments(({document, scopes}) => {
		if (scopes.has('doors')) {
			sceneStore.setDoorState(document);
		}
	});
	Hooks.on('deleteScene', sceneStore.freeScene);
	// a scene viewed again is uploaded afresh
	Hooks.on('canvasReady', () => {
		documentChanges.bump(canvas.scene, 'geometry');
		documentChanges.bump(canvas.scene, 'tokens');
	});
}

export function install() {
	// first, so the door's state is in the store before any other listener is told of the change
	keepSceneStores();
	Hooks.once('init', recordDocumentChanges);
}
