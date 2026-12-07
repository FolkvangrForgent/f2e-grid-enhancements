// Every light, darkness and sound source as a volume for the raycast (wasm/src/raycast/sources.rs): its reach (a sphere, or a
// sound's cylinder) cut to its polygon without walls; barriers cut it in 3D per ray unless its walls are off. `types` is what
// it restricts: darkness sight and light, a priority light darkness, the rest nothing.
//
// Built from documents alone, as core would build them: on every level of a scene not viewed, on the viewed scene's visible
// levels. Kept until the scene's sources generation or viewed level changes; each source's part is kept by the data it is
// built from, so one token moving rebuilds only its light.

import * as constants from '../constants.js';
import * as logs from '../foundry/log.js';
import * as edgeGeometry from '../geometry/edges.js';
import * as gridSpaces from '../perception/grid-spaces.js';
import * as documentChanges from './document-changes.js';
import * as grids from './grid.js';
import * as levelDocuments from './levels.js';
import * as restrictions from './restrictions.js';

const DARKNESS_SOURCE_TYPES = restrictions.maskOfTypes(['sight', 'light']);
const PRIORITY_LIGHT_SOURCE_TYPES = restrictions.maskOfTypes(['darkness']);
// the types some source can restrict
export const SOURCE_TYPES_MASK = DARKNESS_SOURCE_TYPES | PRIORITY_LIGHT_SOURCE_TYPES;

function restrictedTypes(kind, priority) {
	if (kind === 'darkness') {
		return DARKNESS_SOURCE_TYPES;
	}
	return kind === 'light' && priority > 0 ? PRIORITY_LIGHT_SOURCE_TYPES : 0;
}

const isViewed = scene => !!canvas?.ready && canvas.scene === scene;

export function sourceVolumes(scene) {
	const viewed = isViewed(scene);
	const generation = documentChanges.generation(scene, 'sources');
	// on the viewed scene, which levels count depends on the viewed level
	const view = viewed ? scene._view : null;
	let entry = volumesByScene.get(scene);
	if (entry?.viewed !== viewed || entry.generation !== generation || entry.view !== view) {
		entry = {viewed, generation, view, volumes: volumesFromDocuments(scene, viewed)};
		volumesByScene.set(scene, entry);
	}
	return entry.volumes;
}

// The live source of a volume's document on the viewed scene, while core has it active; else null.
export function liveSourceOf(volume, scene) {
	const object = isViewed(scene) ? volume.document?.object : null;
	if (!object) {
		return null;
	}
	const source = volume.kind === 'sound' ? object.source : volume.document.documentName === 'Token' ? object.light : object.lightSource;
	return source?.active ? source : null;
}

// Null without edges or a radius. A light's priority is a hair lower, as it loses to darkness at the same priority
// (PointLightSource#_getEdgeCreationOptions); a sound has none.
function buildVolume({kind, document, priority, x, y, elevation, radius, walls, polygon, occluders, columns = constants.EMPTY_ARRAY, scene}) {
	const edges = polygon?.points ? edgeGeometry.polygonToEdges(polygon.points) : null;
	if (!edges || !(radius > 0)) {
		return null;
	}
	// an unbounded radius means the polygon at every elevation, as in core
	const reach = Number.isFinite(radius) ? (kind === 'sound' ? 'cylinder' : 'sphere') : 'unbounded';
	const [minX, minY, maxX, maxY] = edgeGeometry.boundsOfEdges(edges);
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
		radiusZ: reach === 'unbounded' ? Infinity : radius / grids.gridUnitPixels(scene.grid),
		edges,
		occluders,
		columns,
		minX,
		minY,
		maxX,
		maxY
	};
}

// Plan polygons of live sources (perception/light.js)

const planPolygonByShape = new WeakMap();
export function planPolygon(source) {
	const shape = source.shape;
	if (!shape) {
		return null;
	}
	let polygon = planPolygonByShape.get(shape);
	if (polygon === undefined) {
		polygon = polygonWithoutWalls(source, shape);
		planPolygonByShape.set(shape, polygon);
	}
	return polygon;
}

// Falls back to its own shape (a circle as a polygon).
function polygonWithoutWalls(source, shape) {
	try {
		const config = source._getPolygonConfiguration();
		config.edgeTypes = {...config.edgeTypes, wall: false, source: false};
		config.radius = source.radius;
		return source._getPolygonBackend().create(source.origin, config);
	} catch {
		return shape.points ? shape : (shape.toPolygon?.() ?? null);
	}
}

// Sources from documents

const volumesByScene = new WeakMap();
// The last build of each scene's volumes, returned again when every candidate and sound volume is the same.
const lastBuiltByScene = new WeakMap();

// Each document's candidate (or sound volume), kept while what it is built from is the same.
const builtByDocument = new WeakMap();
function builtFor(document, signature, build) {
	const built = builtByDocument.get(document);
	if (built?.signature === signature) {
		return built.value;
	}
	const value = build();
	builtByDocument.set(document, {signature, value});
	return value;
}

// A candidate's volume, kept while it and the candidates cutting it are the same.
const volumeByCandidate = new WeakMap();
function volumeOf(candidate, cutting, build) {
	const kept = volumeByCandidate.get(candidate);
	if (kept && kept.cutting.length === cutting.length && kept.cutting.every((other, index) => other === cutting[index])) {
		return kept.volume;
	}
	const volume = build();
	volumeByCandidate.set(candidate, {cutting, volume});
	return volume;
}

const isLightDataEmitting = (config, radius, darknessLevel) => radius > 0 && config.angle > 0 && darknessLevel >= config.darkness.min && darknessLevel <= config.darkness.max;

// As core makes them (AmbientLight, Token and AmbientSound #_get…SourceData) at the current darkness level. Unlike core,
// lights and darknesses are suppressed and cut by the others' shapes with walls, not as those are cut by further sources.
// A source by grid spaces reaches as high over each space as the grid's measure keeps its centre in range (a stack of
// octagons for alternating diagonals): its spaces level with it, each a column ({points, halfHeight}).
function columnsOfSpaces(scene, origin, radius) {
	const grid = scene.grid;
	const reach = Math.ceil(radius / grid.size) + 1;
	const center = grid.getOffset(origin);
	const columns = [];
	for (let i = center.i - reach; i <= center.i + reach; i++) {
		for (let j = center.j - reach; j <= center.j + reach; j++) {
			const halfHeight = gridSpaces.spaceHalfHeight(scene, origin, grid.getCenterPoint({i, j}), radius);
			if (halfHeight !== null) {
				columns.push({points: grid.getVertices({i, j}).flatMap(vertex => [vertex.x, vertex.y]), halfHeight});
			}
		}
	}
	return columns;
}

// Whether a light's or token's light is drawn by grid spaces (grid-spaces.js), on its scene's grid.
const isBySpaces = document => !document.parent?.grid?.isGridless && !!document.getFlag(constants.MODULE_ID, gridSpaces.FLAG);

function volumesFromDocuments(scene, viewed) {
	const darknessLevel = (viewed ? canvas.darknessLevel : scene.environment?.darknessLevel) ?? 0;
	const distancePixels = scene.dimensions.distancePixels;
	const shapeGeneration = documentChanges.generation(scene, 'shapes');
	const candidates = [];
	const addCandidate = (document, config, data) => {
		const kind = config.negative ? 'darkness' : 'light';
		// a light on a level not visible from the viewed one lights nothing seen
		if (viewed && data.level && !data.level.isVisible) {
			return;
		}
		if (!isLightDataEmitting(config, data.radius, darknessLevel)) {
			return;
		}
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
			config.priority,
			isBySpaces(document)
		]);
		const candidate = builtFor(document, signature, () => buildCandidate(document, kind, config, data));
		if (candidate) {
			candidates.push(candidate);
		}
	};
	const buildCandidate = (document, kind, config, data) => {
		const backend = CONFIG.Canvas.polygonBackends[kind];
		const origin = {x: data.x, y: data.y, elevation: data.elevation};
		// by grid spaces, as its source is drawn (grid-spaces.js): swept farther, then its spaces kept, reaching their corners
		const bySpaces = isBySpaces(document);
		const radius = bySpaces ? gridSpaces.sweepRadius(data.radius, scene.grid) : data.radius;
		const create = edgeTypes => {
			const polygon = backend.create(origin, {...polygonConfig, edgeTypes});
			if (bySpaces) {
				gridSpaces.snapToGridSpaces(polygon, data.radius, origin, scene);
			}
			return polygon;
		};
		const polygonConfig = {
			type: kind,
			level: data.level,
			radius,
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
				radius,
				walls: data.walls,
				// no source edges: the volumes cut one another below
				shape: create({wall: data.walls, source: false}),
				polygon: create({wall: false, source: false}),
				// as high as the grid's measure reaches over each space, not the sphere's
				columns: bySpaces ? columnsOfSpaces(scene, origin, data.radius) : constants.EMPTY_ARRAY
			};
		} catch (error) {
			logs.warn('could not build a light source', document.uuid, error);
			return null;
		}
	};

	for (const light of scene.lights) {
		const {config, hidden, x, y, elevation, rotation, walls, levels} = light;
		if (hidden) {
			continue;
		}
		const radius = Math.max(Math.abs(config.dim), Math.abs(config.bright)) * distancePixels;
		addCandidate(light, config, {x, y, elevation, rotation, walls, radius, externalRadius: 0, level: levelDocuments.inferLevelFromElevation(scene, elevation, levels)});
	}
	for (const token of scene.tokens) {
		const {hidden, light} = token;
		if (hidden || !(light.dim || light.bright)) {
			continue;
		}
		if (token.hasStatusEffect(CONFIG.specialStatusEffects.BURROW)) {
			continue;
		}
		// the destination: core moves the document's own fields along while it animates
		const settled = token._source;
		const {width, height} = token.getSize(settled);
		const externalRadius = Math.min(width, height) / 2;
		// Token#getLightRadius
		const lightRadius = units => (units ? Math.abs(units) * distancePixels + externalRadius : 0);
		const radius = Math.max(lightRadius(light.dim), lightRadius(light.bright));
		const {x, y, elevation} = token.getLightOrigin(settled);
		const level = scene.levels.get(settled.level) ?? levelDocuments.inferLevelFromElevation(scene, elevation);
		addCandidate(token, light, {x, y, elevation, rotation: settled.rotation, walls: true, radius, externalRadius, level});
	}

	const soundVolumes = [];
	for (const sound of scene.sounds) {
		const volume = soundVolumeFromDocument(sound, scene, viewed, darknessLevel, distancePixels, shapeGeneration);
		if (volume) {
			soundVolumes.push(volume);
		}
	}
	// core initialized a source again as it was: keep the volumes already uploaded
	const last = lastBuiltByScene.get(scene);
	const isSame = (first, second) => first.length === second.length && first.every((item, index) => item === second[index]);
	if (last && isSame(last.candidates, candidates) && isSame(last.soundVolumes, soundVolumes)) {
		return last.volumes;
	}

	// suppressed: darkness inside a light of higher priority, a light inside darkness of at least its priority
	const isInsideShapeOf = (candidate, other) => other.shape?.points?.length >= 6 && other.shape.contains(candidate.x, candidate.y);
	const suppressesOrCuts = (other, candidate) =>
		candidate.kind === 'darkness' ? other.kind === 'light' && other.priority > candidate.priority : other.kind === 'darkness' && other.priority >= candidate.priority;
	const active = candidates.filter(candidate => !candidates.some(other => other !== candidate && suppressesOrCuts(other, candidate) && isInsideShapeOf(candidate, other)));

	// cut by the others restricting it, as core's sweep is by their edges (ClockwiseSweepPolygon#_determineEdgeTypes)
	const occluderByCandidate = new Map();
	const occluderOf = candidate => {
		if (!occluderByCandidate.has(candidate)) {
			const edges = candidate.shape?.points ? edgeGeometry.polygonToEdges(candidate.shape.points) : null;
			const [minX, minY, maxX, maxY] = edges ? edgeGeometry.boundsOfEdges(edges) : [];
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
				occluders: occluders.length ? occluders : constants.EMPTY_ARRAY,
				columns: candidate.columns,
				scene
			});
		});
		if (volume) {
			volumes.push(volume);
		}
	}
	volumes.push(...soundVolumes);
	lastBuiltByScene.set(scene, {candidates, soundVolumes, volumes});
	return volumes;
}

// Heard as AmbientSound#isAudible has it (a path, not hidden, a radius, the darkness level in its range).
function soundVolumeFromDocument(sound, scene, viewed, darknessLevel, distancePixels, shapeGeneration) {
	const {x, y, elevation, walls, levels, path, hidden, darkness} = sound;
	const radius = sound.radius * distancePixels;
	if (!path || hidden || !(radius > 0) || darknessLevel < (darkness.min ?? 0) || darknessLevel > (darkness.max ?? 1)) {
		return null;
	}
	const level = levelDocuments.inferLevelFromElevation(scene, elevation, levels);
	if (viewed && level && !level.isVisible) {
		return null;
	}
	const signature = JSON.stringify([shapeGeneration, level?.id, x, y, elevation, walls, radius]);
	return builtFor(sound, signature, () => {
		try {
			const polygon = CONFIG.Canvas.polygonBackends.sound.create({x, y, elevation}, {type: 'sound', level, radius, useThreshold: true, edgeTypes: {wall: false}});
			return buildVolume({kind: 'sound', document: sound, priority: null, x, y, elevation, radius, walls, polygon, occluders: constants.EMPTY_ARRAY, scene});
		} catch (error) {
			logs.warn('could not build a sound source', sound.uuid, error);
			return null;
		}
	});
}
