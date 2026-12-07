// Every create, update and delete of the documents the caches are built from, as a change:
//
//   documentName, event ('create', 'update' or 'delete'), document, changes (an update's),
//   scene: the document's scene (the scene itself for a scene update); null for an active effect, whose actor's tokens can be
//     on any scene
//   isDoorStateOnly: a wall update that changes nothing but its door's state
//   regionsTurnedOnOrOff: for a token update that hides or shows the token, the regions attached to it, which core makes
//     inactive or active without updating them
//   scopes: what the change touches (SCOPES), each scope with a count per scene (generation) that caches keep and compare
//
// The scopes, and the one place that says which documents and fields reach each:
//   geometry: walls (but a door's state alone), regions and their behaviors, levels, the scene's grid and levels, and a token
//     hidden or shown with regions attached; the scene store's static part and the floors lit from it
//   doors: a door's state alone
//   tokens: a token's place, size, shape or level
//   shapes: what a source's shape with walls depends on beyond its own data: walls (doors too), levels, the scene
//   sources: lights, sounds, a token's light (its Light by Grid Distance flag too) or what places it, actors' effects (a burrowing token's light, on any scene), and
//     every shapes change; also bumped (bump) when core initializes a source on the viewed scene

import * as constants from '../constants.js';
import * as gridSpaces from '../perception/grid-spaces.js';
import * as barrierDocuments from './barriers.js';
import * as levelDocuments from './levels.js';

export const DOCUMENT_NAMES = ['Wall', 'Region', 'RegionBehavior', 'Level', 'Token', 'AmbientLight', 'AmbientSound', 'ActiveEffect'];
const WALL_FIELDS_OF_DOOR_STATE = new Set(['_id', 'ds']);
// attachment counts because a region attached to a hidden token is inactive.
const REGION_FIELDS_MOVING_BARRIERS = new Set(['shapes', 'elevation', 'levels', 'hidden', 'attachment']);

const TOKEN_FIELDS_OF_GEOMETRY = new Set(['x', 'y', 'elevation', 'width', 'height', 'depth', 'shape', 'level']);
const TOKEN_FIELDS_OF_SOURCES = new Set([...TOKEN_FIELDS_OF_GEOMETRY, 'rotation', 'light', 'hidden']);
const SCENE_FIELDS_OF_GEOMETRY = new Set(['grid', 'levels']);
const SCOPES = ['geometry', 'doors', 'tokens', 'shapes', 'sources'];

const listeners = [];

// Each scene's count per scope; an actor's effects count for every scene.
const generationsByScene = new WeakMap();
const everySceneGenerations = Object.fromEntries(SCOPES.map(scope => [scope, 0]));

export const generation = (scene, scope) => (generationsByScene.get(scene)?.[scope] ?? 0) + everySceneGenerations[scope];

// For what changes without a document update (a source core initializes, a scene viewed again). Listeners are not told.
export function bump(scene, scope) {
	if (!scene) {
		everySceneGenerations[scope]++;
		return;
	}
	let generations = generationsByScene.get(scene);
	if (!generations) {
		generationsByScene.set(scene, (generations = Object.fromEntries(SCOPES.map(name => [name, 0]))));
	}
	generations[scope]++;
}

export function listenToDocuments(listener) {
	listeners.push(listener);
}

function classify(documentName, event, document, changes) {
	const scene = documentName === 'ActiveEffect' ? null : levelDocuments.sceneOf(document);
	const isDoorStateOnly = documentName === 'Wall' && event === 'update' && Object.keys(changes).every(key => WALL_FIELDS_OF_DOOR_STATE.has(key));
	const regionsTurnedOnOrOff = documentName === 'Token' && event === 'update' && 'hidden' in changes ? barrierDocuments.regionsAttachedTo(document) : [];
	return withScopes({documentName, event, document, changes, scene, isDoorStateOnly, regionsTurnedOnOrOff});
}

const changesAny = (change, fields) => change.event !== 'update' || Object.keys(change.changes).some(key => fields.has(key));

// The Light by Grid Distance flag (grid-spaces.js) is no source data in core, but changes the light's shape and volume.
const changesGridDistanceFlag = change => {
	const flags = change.changes?.flags?.[constants.MODULE_ID];
	return !!flags && (gridSpaces.FLAG in flags || `-=${gridSpaces.FLAG}` in flags);
};

function scopesOf(change) {
	const {documentName, isDoorStateOnly, regionsTurnedOnOrOff} = change;
	const scopes = new Set();
	switch (documentName) {
		case 'Wall':
			scopes.add(isDoorStateOnly ? 'doors' : 'geometry').add('shapes');
			break;
		case 'Region':
		case 'RegionBehavior':
			scopes.add('geometry');
			break;
		case 'Level':
			scopes.add('geometry').add('shapes');
			break;
		case 'Scene':
			scopes.add('shapes');
			if (changesAny(change, SCENE_FIELDS_OF_GEOMETRY)) {
				scopes.add('geometry');
			}
			break;
		case 'Token':
			if (regionsTurnedOnOrOff.length) {
				scopes.add('geometry');
			}
			if (changesAny(change, TOKEN_FIELDS_OF_GEOMETRY)) {
				scopes.add('tokens');
			}
			if (changesAny(change, TOKEN_FIELDS_OF_SOURCES) || changesGridDistanceFlag(change)) {
				scopes.add('sources');
			}
			break;
		case 'AmbientLight':
		case 'AmbientSound':
		case 'ActiveEffect':
			scopes.add('sources');
	}
	if (scopes.has('shapes')) {
		scopes.add('sources');
	}
	return scopes;
}

function withScopes(change) {
	change.scopes = scopesOf(change);
	for (const scope of change.scopes) {
		bump(change.scene, scope);
	}
	return change;
}

// Called by sync/ for each create, update and delete of DOCUMENT_NAMES and each scene update: the change's scopes are bumped,
// then the listeners told.
export function record(documentName, event, document, changes) {
	if (documentName === 'Scene') {
		notify(withScopes({documentName, event, document, changes, scene: document, isDoorStateOnly: false, regionsTurnedOnOrOff: []}));
		return;
	}
	notify(classify(documentName, event, document, event === 'update' ? changes : undefined));
}

function notify(change) {
	for (const listener of listeners) {
		listener(change);
	}
}

// When a region with a barrier behavior changes where its barriers are or what they do, its token being hidden or shown included.
export function listenToBarrierRegions(isBarrierBehavior, onRegionChanged) {
	listenToDocuments(({documentName, event, document, changes, regionsTurnedOnOrOff}) => {
		if (documentName === 'RegionBehavior') {
			if (isBarrierBehavior(document)) {
				onRegionChanged(document.parent);
			}
		} else if (documentName === 'Region') {
			if (!document.behaviors.some(isBarrierBehavior)) {
				return;
			}
			if (event !== 'update' || Object.keys(changes).some(key => REGION_FIELDS_MOVING_BARRIERS.has(key))) {
				onRegionChanged(document);
			}
		} else {
			for (const region of regionsTurnedOnOrOff) {
				if (region.behaviors.some(isBarrierBehavior)) {
					onRegionChanged(region);
				}
			}
		}
	});
}
