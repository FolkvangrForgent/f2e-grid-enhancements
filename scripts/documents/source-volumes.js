// Every light, darkness and sound source: its reach (a light's or darkness's sphere, a sound's cylinder, as
// PointSoundSource#getVolumeMultiplier hears it) cut to its polygon without walls; barriers cut it in 3D as each ray is cast
// (wasm/src/raycast/sources.rs), unless its walls are off (`walls`). `types` is what it restricts: darkness sight and light, a light with a priority above 0
// darkness, the rest nothing (raycastSources passes through them all, blocking only through those).
//
// They are built from the scene's ambient lights, token lights and ambient sounds as core would build them
// (volumesFromDocuments), on every level, whether or not the scene is viewed or the level shown. Only documents count: a
// source core has on the canvas with no document behind it is left out, and a live source only lends a span its `source`
// (liveSourceOf). A scene's volumes are kept until a light, sound, token, wall, level or the scene changes, or, on the viewed scene, core initializes a light, darkness or
// sound source (which also catches what changes a source without a document update, such as a darkness transition or a
// system deriving a token's light). Each source's own part is kept by the data it is built from, so rebuilding after one
// token moves remakes that token's light alone.

import * as log from '../foundry/log.js';
import * as patch from '../foundry/patch.js';
import {boundsOfEdges, polygonToEdges} from '../geometry/edges.js';
import {listenToDocuments} from './document-changes.js';
import {gridUnitPixels} from './grid.js';
import {inferLevelFromElevation} from './levels.js';
import {EMPTY_ARRAY, maskOfTypes} from './restrictions.js';

const DARKNESS_SOURCE_TYPES = maskOfTypes(['sight', 'light']);
const PRIORITY_LIGHT_SOURCE_TYPES = maskOfTypes(['darkness']);
// the types some source can restrict
export const SOURCE_TYPES_MASK = DARKNESS_SOURCE_TYPES | PRIORITY_LIGHT_SOURCE_TYPES;

function restrictedTypes(kind, priority) {
	if (kind === 'darkness') return DARKNESS_SOURCE_TYPES;
	return kind === 'light' && priority > 0 ? PRIORITY_LIGHT_SOURCE_TYPES : 0;
}

const isViewed = scene => !!canvas?.ready && canvas.scene === scene;

export function sourceVolumes(scene) {
	const viewed = isViewed(scene);
	let entry = volumesByScene.get(scene);
	if (entry?.viewed !== viewed) {
		entry = {viewed, volumes: volumesFromDocuments(scene, viewed)};
		volumesByScene.set(scene, entry);
	}
	return entry.volumes;
}

// The live source of a volume's document on the viewed scene, while core has it active; else null.
export function liveSourceOf(volume, scene) {
	const object = isViewed(scene) ? volume.document?.object : null;
	if (!object) return null;
	const source = volume.kind === 'sound' ? object.source : volume.document.documentName === 'Token' ? object.light : object.lightSource;
	return source?.active ? source : null;
}

// exist. A light's priority is a hair lower, as it loses to darkness at the same priority
// (PointLightSource#_getEdgeCreationOptions); a sound has none.
function buildVolume({kind, document, priority, x, y, elevation, radius, walls, polygon, occluders, scene}) {
	const edges = polygon?.points ? polygonToEdges(polygon.points) : null;
	if (!edges || !(radius > 0)) return null;
	// an unbounded radius means the polygon at every elevation, as in core
	const reach = !Number.isFinite(radius) ? 'unbounded' : kind === 'sound' ? 'cylinder' : 'sphere';
	const [minX, minY, maxX, maxY] = boundsOfEdges(edges);
	const sourcePriority = kind === 'sound' ? null : priority;
	return {
		kind,
		document,
		types: restrictedTypes(kind, priority),
		ownType: kind,
		sourcePriority,
		priority: kind === 'light' ? priority - 0.5 : (sourcePriority ?? 0),
		reach,
		walls: walls !== false,
		centerX: x,
		centerY: y,
		centerZ: elevation,
		radiusXY: radius,
		radiusZ: reach === 'unbounded' ? Infinity : radius / gridUnitPixels(scene.grid),
		edges,
		occluders,
		minX,
		minY,
		maxX,
		maxY
	};
}

// Plan polygons of live sources (perception/light.js)

// For any light or darkness source, priority or not.
const planPolygonByShape = new WeakMap();
export function planPolygon(source) {
	const shape = source.shape;
	if (!shape) return null;
	let polygon = planPolygonByShape.get(shape);
	if (polygon === undefined) {
		polygon = polygonWithoutWalls(source, shape);
		planPolygonByShape.set(shape, polygon);
	}
	return polygon;
}

// Its own shape where that cannot be made (as a polygon, for a circle).
function polygonWithoutWalls(source, shape) {
	try {
		const config = source._getPolygonConfiguration();
		config.edgeTypes = {...config.edgeTypes, wall: false};
		config.radius = source.radius;
		return source._getPolygonBackend().create(source.origin, config);
	} catch {
		return shape.points ? shape : (shape.toPolygon?.() ?? null);
	}
}

// Sources from documents

let volumesByScene = new WeakMap();
// bumped when what a source's shape with walls depends on beyond its own data changes (walls, levels, the scene)
const shapeGenerationByScene = new WeakMap();
const SOURCE_TYPES = new Set(['light', 'darkness', 'sound']);

export function install() {
	listenToDocuments(forgetVolumesOnDocumentChange);
	patch.add('foundry.canvas.sources.BaseEffectSource.prototype.initialize', (wrapped, source, ...args) => {
		const result = wrapped(...args);
		// a token's sources are initialized every frame it animates; what is read from it (its destination) does not change then
		if (SOURCE_TYPES.has(source.constructor.sourceType) && canvas?.scene && !source.object?.animationContexts?.size) volumesByScene.delete(canvas.scene);
		return result;
	});
}

const DOCUMENTS_VOLUMES_ARE_BUILT_FROM = new Set(['AmbientLight', 'AmbientSound', 'Token', 'Wall', 'Level', 'Scene']);
const DOCUMENTS_SHAPES_DEPEND_ON = new Set(['Wall', 'Level', 'Scene']);

function forgetVolumesOnDocumentChange({documentName, scene}) {
	// a token's burrowing status comes from its actor's effects, and an actor's tokens can be on any scene
	if (documentName === 'ActiveEffect') volumesByScene = new WeakMap();
	else if (scene && DOCUMENTS_VOLUMES_ARE_BUILT_FROM.has(documentName)) {
		volumesByScene.delete(scene);
		if (DOCUMENTS_SHAPES_DEPEND_ON.has(documentName)) shapeGenerationByScene.set(scene, (shapeGenerationByScene.get(scene) ?? 0) + 1);
	}
}

// The last build of each scene's volumes, returned again when every candidate and sound volume is the same.
const lastBuiltByScene = new WeakMap();

// Each document's candidate (or sound volume), kept while what it is built from is the same.
const builtByDocument = new WeakMap();
function builtFor(document, signature, build) {
	const built = builtByDocument.get(document);
	if (built?.signature === signature) return built.value;
	const value = build();
	builtByDocument.set(document, {signature, value});
	return value;
}

// A candidate's volume, kept while it and the candidates cutting it are the same.
const volumeByCandidate = new WeakMap();
function volumeOf(candidate, cutting, build) {
	const kept = volumeByCandidate.get(candidate);
	if (kept && kept.cutting.length === cutting.length && kept.cutting.every((other, index) => other === cutting[index])) return kept.volume;
	const volume = build();
	volumeByCandidate.set(candidate, {cutting, volume});
	return volume;
}

const isLightDataEmitting = (config, radius, darknessLevel) => radius > 0 && config.angle > 0 && darknessLevel >= config.darkness.min && darknessLevel <= config.darkness.max;

// As core would make them (AmbientLight#_getLightSourceData, Token#_getLightSourceData, AmbientSound#_getSoundSourceData), at
// the canvas's darkness level on the viewed scene, else the scene's own. Other than core: a light or darkness source is suppressed
// (PointDarknessSource / PointLightSource suppression) by the other sources' shapes with walls, before suppression; and each
// is cut by the others' shapes with walls, not as those are cut by further sources. Sounds take no part in either, as in core.
function volumesFromDocuments(scene, viewed) {
	const darknessLevel = (viewed ? canvas.darknessLevel : scene.environment?.darknessLevel) ?? 0;
	const distancePixels = scene.dimensions.distancePixels;
	const shapeGeneration = shapeGenerationByScene.get(scene) ?? 0;
	const candidates = [];
	const addCandidate = (document, config, data) => {
		const kind = config.negative ? 'darkness' : 'light';
		if (!isLightDataEmitting(config, data.radius, darknessLevel)) return;
		const signature = JSON.stringify([
			shapeGeneration,
			data.level?.id,
			data.x,
			data.y,
			data.elevation,
			data.rotation,
			data.walls,
			data.radius,
			data.externalRadius,
			config.negative,
			config.angle,
			config.priority
		]);
		const candidate = builtFor(document, signature, () => buildCandidate(document, kind, config, data));
		if (candidate) candidates.push(candidate);
	};
	const buildCandidate = (document, kind, config, data) => {
		const backend = CONFIG.Canvas.polygonBackends[kind];
		const origin = {x: data.x, y: data.y, elevation: data.elevation};
		const polygonConfig = {
			type: kind,
			level: data.level,
			radius: data.radius,
			externalRadius: data.externalRadius,
			angle: config.angle,
			rotation: data.rotation,
			priority: config.priority,
			useThreshold: true
		};
		try {
			return {
				kind,
				document,
				priority: config.priority,
				...origin,
				radius: data.radius,
				walls: data.walls,
				// the shape core would give it (without other sources), and the volume's polygon, without walls
				shape: backend.create(origin, {...polygonConfig, edgeTypes: {wall: data.walls}}),
				polygon: backend.create(origin, {...polygonConfig, edgeTypes: {wall: false}})
			};
		} catch (error) {
			log.warn('could not build a light source', document.uuid, error);
			return null;
		}
	};

	for (const light of scene.lights) {
		const {config, hidden, x, y, elevation, rotation, walls, levels} = light;
		if (hidden) continue;
		const radius = Math.max(Math.abs(config.dim), Math.abs(config.bright)) * distancePixels;
		addCandidate(light, config, {x, y, elevation, rotation, walls, radius, externalRadius: 0, level: inferLevelFromElevation(scene, elevation, levels)});
	}
	for (const token of scene.tokens) {
		const {hidden, light} = token;
		if (hidden || !(light.dim || light.bright)) continue;
		if (token.hasStatusEffect(CONFIG.specialStatusEffects.BURROW)) continue;
		// where its move ends: core moves the document's own fields along while it animates, its source data is the destination
		const settled = token._source;
		const {width, height} = token.getSize(settled);
		const externalRadius = Math.min(width, height) / 2;
		// Token#getLightRadius
		const lightRadius = units => (units ? Math.abs(units) * distancePixels + externalRadius : 0);
		const radius = Math.max(lightRadius(light.dim), lightRadius(light.bright));
		const {x, y, elevation} = token.getLightOrigin(settled);
		const level = scene.levels.get(settled.level) ?? inferLevelFromElevation(scene, elevation);
		addCandidate(token, light, {x, y, elevation, rotation: settled.rotation, walls: true, radius, externalRadius, level});
	}

	const soundVolumes = [];
	for (const sound of scene.sounds) {
		const volume = soundVolumeFromDocument(sound, scene, darknessLevel, distancePixels, shapeGeneration);
		if (volume) soundVolumes.push(volume);
	}
	// nothing any source is built from changed (core initialized a source again as it was): the same volumes, uploaded already
	const last = lastBuiltByScene.get(scene);
	const isSame = (first, second) => first.length === second.length && first.every((item, index) => item === second[index]);
	if (last && isSame(last.candidates, candidates) && isSame(last.soundVolumes, soundVolumes)) return last.volumes;

	// suppressed: darkness inside a light of higher priority, a light inside darkness of at least its priority
	const isInsideShapeOf = (candidate, other) => other.shape?.points?.length >= 6 && other.shape.contains(candidate.x, candidate.y);
	const suppressesOrCuts = (other, candidate) =>
		candidate.kind === 'darkness' ? other.kind === 'light' && other.priority > candidate.priority : other.kind === 'darkness' && other.priority >= candidate.priority;
	const active = candidates.filter(candidate => !candidates.some(other => other !== candidate && suppressesOrCuts(other, candidate) && isInsideShapeOf(candidate, other)));

	// each is cut by the edges of the others restricting it, as core's sweep is by their edges (ClockwiseSweepPolygon
	// #_determineEdgeTypes: source edges at or above the polygon's priority; a light's edges are a hair lower)
	const occluderByCandidate = new Map();
	const occluderOf = candidate => {
		if (!occluderByCandidate.has(candidate)) {
			const edges = candidate.shape?.points ? polygonToEdges(candidate.shape.points) : null;
			const [minX, minY, maxX, maxY] = edges ? boundsOfEdges(edges) : [];
			occluderByCandidate.set(candidate, edges && {edges, minX, minY, maxX, maxY});
		}
		return occluderByCandidate.get(candidate);
	};
	const volumes = [];
	for (const candidate of active) {
		const cutting = active.filter(other => other !== candidate && suppressesOrCuts(other, candidate));
		const volume = volumeOf(candidate, cutting, () => {
			const occluders = cutting.map(occluderOf).filter(Boolean);
			return buildVolume({
				kind: candidate.kind,
				document: candidate.document,
				priority: candidate.priority,
				x: candidate.x,
				y: candidate.y,
				elevation: candidate.elevation,
				radius: candidate.radius,
				walls: candidate.walls,
				polygon: candidate.polygon,
				occluders: occluders.length ? occluders : EMPTY_ARRAY,
				scene
			});
		});
		if (volume) volumes.push(volume);
	}
	volumes.push(...soundVolumes);
	lastBuiltByScene.set(scene, {candidates, soundVolumes, volumes});
	return volumes;
}

// Heard as AmbientSound#isAudible has it (a path, not hidden, a radius, the darkness level in its range).
function soundVolumeFromDocument(sound, scene, darknessLevel, distancePixels, shapeGeneration) {
	const {x, y, elevation, walls, levels, path, hidden, darkness} = sound;
	const radius = sound.radius * distancePixels;
	if (!path || hidden || !(radius > 0) || darknessLevel < (darkness.min ?? 0) || darknessLevel > (darkness.max ?? 1)) return null;
	const level = inferLevelFromElevation(scene, elevation, levels);
	const signature = JSON.stringify([shapeGeneration, level?.id, x, y, elevation, walls, radius]);
	return builtFor(sound, signature, () => {
		try {
			const polygon = CONFIG.Canvas.polygonBackends.sound.create({x, y, elevation}, {type: 'sound', level, radius, useThreshold: true, edgeTypes: {wall: false}});
			return buildVolume({kind: 'sound', document: sound, priority: null, x, y, elevation, radius, walls, polygon, occluders: EMPTY_ARRAY, scene});
		} catch (error) {
			log.warn('could not build a sound source', sound.uuid, error);
			return null;
		}
	});
}
