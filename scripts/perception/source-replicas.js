// Core makes sources only for the viewed level's lights and sounds. In 3D mode each light or sound of a visible level whose
// volume reaches the viewed level gets a replica source there, with no placeable, at its own elevation, so barriers between
// cut it in 3D.

import * as constants from '../constants.js';
import * as documentChanges from '../documents/document-changes.js';
import * as sourceVolumes from '../documents/source-volumes.js';
import * as gridSpaces from './grid-spaces.js';
import * as mode from './mode.js';

const replicasBySourceId = new Map();

const REPLICATED_DOCUMENTS = new Set(['AmbientLight', 'AmbientSound']);

const replicaSourceId = document => `${document.documentName}.${document.id}.f2eReplica`;

// The level a source is perceived from: a replica's own document's (the one of its levels holding its elevation, else the first),
// so it is cut and tested as on the level it is placed on; it sits on the viewed level only so core draws it there.
export function perceptionLevel(source) {
	const document = source?.f2eDocument;
	const scene = document?.parent;
	if (!scene) {
		return source?.level;
	}
	const levels = [...document.levels].map(id => scene.levels.get(id)).filter(Boolean);
	const elevation = document.elevation ?? 0;
	return levels.find(level => level.elevation.bottom <= elevation && elevation <= level.elevation.top) ?? levels[0] ?? source.level;
}

const reachesLevel = (volume, level) => volume.centerZ - volume.radiusZ <= level.elevation.top && volume.centerZ + volume.radiusZ >= level.elevation.bottom;

function sourceClassOf(document) {
	if (document.documentName === 'AmbientSound') {
		return CONFIG.Canvas.soundSourceClass;
	}
	return document.config.negative ? CONFIG.Canvas.darknessSourceClass : CONFIG.Canvas.lightSourceClass;
}

// As AmbientLight#_getLightSourceData and AmbientSound#_getSoundSourceData, on the viewed level.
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

// so only a replica whose data changed is initialized again
const signatureBySourceId = new Map();

function addPerceptionFlagsFor(replica, flags) {
	if (replica.constructor.sourceType === 'sound') {
		flags.refreshSounds = true;
	} else {
		flags.refreshLighting = flags.refreshVision = true;
	}
}

function destroyReplica(sourceId, flags = {}) {
	const replica = replicasBySourceId.get(sourceId);
	if (replica) {
		addPerceptionFlagsFor(replica, flags);
		replica.destroy();
	}
	replicasBySourceId.delete(sourceId);
	signatureBySourceId.delete(sourceId);
}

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

// Touches only replicas added, removed or changed.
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
		const signature = JSON.stringify([data, document.getFlag(constants.MODULE_ID, gridSpaces.FLAG) ?? false]);
		let replica = replicasBySourceId.get(sourceId);
		if (replica && replica instanceof sourceClass && signatureBySourceId.get(sourceId) === signature) {
			continue;
		}
		if (replica) {
			destroyReplica(sourceId, flags);
		}
		replica = new sourceClass({sourceId, object: null});
		replica.f2eDocument = document;
		replicasBySourceId.set(sourceId, replica);
		signatureBySourceId.set(sourceId, signature);
		replica.initialize(data);
		replica.add();
		addPerceptionFlagsFor(replica, flags);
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
		for (const sourceId of replicasBySourceId.keys()) {
			destroyReplica(sourceId);
		}
	});
	documentChanges.listenToDocuments(({scene, scopes}) => {
		if (scopes.has('sources') && (!scene || scene === canvas?.scene)) {
			syncReplicas();
		}
	});
	mode.onChange(syncReplicas);
}
