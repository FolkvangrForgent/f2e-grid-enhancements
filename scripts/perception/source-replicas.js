// Core makes light, darkness and sound sources only for the lights and sounds on the viewed level. With 3D Perception on, the
// source volumes (documents/source-volumes.js) are the one truth of what lights and sounds where on the levels connected to
// the viewed one: every light or sound of such a level whose volume reaches the viewed level's elevations is given a source
// on the viewed level too, with no placeable behind it, which core draws, plays and initializes again with its own. It keeps
// its own elevation, so a light's shape is cut in 3D by the barriers and floor surfaces between (floors/index.js lights the
// floors at or below a source) and a sound is heard through them by the raycast (sound.js). Levels not connected take no
// part in the volumes, so nothing of theirs is replicated.

import * as documentChanges from '../documents/document-changes.js';
import * as sourceVolumes from '../documents/source-volumes.js';
import * as gridSpaces from './grid-spaces.js';
import * as mode from './mode.js';

// By source id, on the viewed scene and level.
const replicasBySourceId = new Map();

const REPLICATED_DOCUMENTS = new Set(['AmbientLight', 'AmbientSound']);

const replicaSourceId = document => `${document.documentName}.${document.id}.f2eReplica`;

const reachesLevel = (volume, level) => volume.centerZ - volume.radiusZ <= level.elevation.top && volume.centerZ + volume.radiusZ >= level.elevation.bottom;

function sourceClassOf(document) {
	if (document.documentName === 'AmbientSound') {
		return CONFIG.Canvas.soundSourceClass;
	}
	return document.config.negative ? CONFIG.Canvas.darknessSourceClass : CONFIG.Canvas.lightSourceClass;
}

// As AmbientLight#_getLightSourceData and AmbientSound#_getSoundSourceData have it, but on the viewed level. The volume
// exists, so the light is emitting and the sound audible.
function sourceData(document, level) {
	const {distancePixels} = canvas.dimensions;
	const {x, y, elevation, walls} = document;
	if (document.documentName === 'AmbientSound') {
		const {path, volume, easing, effects, radius} = document;
		return {x, y, level: level.id, elevation, radius: radius * distancePixels, walls, path, volume, easing, effects: foundry.utils.deepClone(effects), preview: false, disabled: false};
	}
	const {rotation, vision, config} = document;
	return foundry.utils.mergeObject(config.toObject(false), {
		x,
		y,
		level: level.id,
		elevation,
		rotation,
		walls,
		vision,
		dim: config.dim * distancePixels,
		bright: config.bright * distancePixels,
		seed: document.getFlag('core', 'animationSeed'),
		disabled: false,
		preview: false
	});
}

// A replica and the data it was last initialized with (JSON), so only one whose data changed is initialized again.
const signatureBySourceId = new Map();

// What perception is asked for when one replica changes: its lighting and vision, or its sound, drawn again. Replicas exist
// only with 3D mode on, where no source makes edges (perception/sources.js): a darkness or priority light has the sources it cuts
// made again itself.
function perceptionFlagsFor(replica, flags) {
	if (replica.constructor.sourceType === 'sound') {
		flags.refreshSounds = true;
	} else {
		flags.refreshLighting = flags.refreshVision = true;
	}
}

function destroyReplica(sourceId, flags = {}) {
	const replica = replicasBySourceId.get(sourceId);
	if (replica) {
		perceptionFlagsFor(replica, flags);
		replica.destroy();
	}
	replicasBySourceId.delete(sourceId);
	signatureBySourceId.delete(sourceId);
}

// on tear-down: the canvas asks nothing more of perception
function destroyAllReplicas() {
	for (const sourceId of replicasBySourceId.keys()) {
		destroyReplica(sourceId);
	}
}

// The ambient lights and sounds of other levels the viewed level's volumes hold that reach it.
function documentsToReplicate(level) {
	if (!mode.isOn()) {
		return [];
	}
	const documents = new Set();
	for (const volume of sourceVolumes.sourceVolumes(canvas.scene)) {
		const document = volume.document;
		if (REPLICATED_DOCUMENTS.has(document?.documentName) && !document.includedInLevel(level) && reachesLevel(volume, level)) {
			documents.add(document);
		}
	}
	return [...documents];
}

// Brings the replicas in line with the volumes: only those added, removed or whose data changed are touched, and perception
// is asked for what they need (nothing when none changed).
function syncReplicas() {
	if (!canvas?.ready || !canvas.level) {
		return;
	}
	const level = canvas.level;
	const wanted = documentsToReplicate(level);
	const wantedIds = new Set(wanted.map(replicaSourceId));
	const flags = {};
	for (const sourceId of replicasBySourceId.keys()) {
		if (!wantedIds.has(sourceId)) {
			destroyReplica(sourceId, flags);
		}
	}
	for (const document of wanted) {
		const sourceId = replicaSourceId(document);
		const sourceClass = sourceClassOf(document);
		const data = sourceData(document, level);
		const signature = JSON.stringify([data, document.getFlag('f2e-grid-enhancements', gridSpaces.FLAG) ?? false]);
		let replica = replicasBySourceId.get(sourceId);
		if (replica && replica instanceof sourceClass && signatureBySourceId.get(sourceId) === signature) {
			continue;
		}
		if (replica) {
			destroyReplica(sourceId, flags);
		}
		replica = new sourceClass({sourceId, object: null});
		// what it is drawn for, as a placeable's source has its document (grid-spaces.js)
		replica.f2eDocument = document;
		replicasBySourceId.set(sourceId, replica);
		signatureBySourceId.set(sourceId, signature);
		replica.initialize(data);
		replica.add();
		perceptionFlagsFor(replica, flags);
	}
	if (Object.keys(flags).length) {
		canvas.perception.update(flags);
	}
}

export function install() {
	Hooks.on('canvasReady', () => {
		syncReplicas();
		canvas.environment.addEventListener('darknessChange', syncReplicas);
	});
	Hooks.on('canvasTearDown', () => {
		canvas.environment?.removeEventListener('darknessChange', syncReplicas);
		destroyAllReplicas();
	});
	documentChanges.listenToDocuments(({scene, scopes}) => {
		if (scopes.has('sources') && (!scene || scene === canvas?.scene)) {
			syncReplicas();
		}
	});
	mode.onChange(syncReplicas);
}
