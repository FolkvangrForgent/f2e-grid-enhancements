import * as caches from '../../cache.js';
import * as floorsCodec from '../../crate/floors-codec.js';
import * as sceneStore from '../../crate/scene-store.js';
import * as sourceUpload from '../../crate/source-upload.js';
import * as documentChanges from '../../documents/document-changes.js';
import * as restrictions from '../../documents/restrictions.js';
import * as logs from '../../foundry/log.js';
import * as shapeValidity from '../shape-validity.js';
import * as workers from '../workers/index.js';

// Every top or bottom barrier is a floor (a roof's faces sloped). At each point the floor shown is the highest at or below the
// source, else the lowest bottom of the levels it sees; levels are no floors of their own. A floor is lit where a ray from the
// source reaches it: the barriers between cast shadows projected from the source onto the floor's plane, so shadows stay
// polygons. Lit by the crate (wasm/src/floors/), in the workers while they are up.

// Kept while the scene's geometry and doors stay the same: core remakes every light's shape on each lighting refresh.
const litAreasCacheByScene = new WeakMap();

// The lit floors as the crate's encoded path list (a count, then each path's point count and coordinates), shared with the
// cache: don't change it. With the workers up a source keeps its last result until its new one arrives, so they come with the
// elevation they were lit from ({paths, elevation}). Throws when the module has not loaded.
export function encodedLitFloors(source, box) {
	const {scene, origin, type, level, radius = Infinity, externalRadius = 0, useThreshold = true, priority = 0, sphereRadius = radius, pointSource} = source;
	const index = sceneStore.getSceneIndex(scene);
	const volumes = sourceUpload.uploadSourceVolumes(scene, index);
	let litAreas = litAreasCacheByScene.get(scene);
	const generation = `${documentChanges.generation(scene, 'geometry')}|${documentChanges.generation(scene, 'doors')}`;
	if (litAreas?.generation !== generation) {
		litAreasCacheByScene.set(scene, (litAreas = {generation, paths: caches.leastRecentlyUsed(256)}));
	}
	const cacheKey = [
		origin.x,
		origin.y,
		origin.elevation ?? 0,
		type,
		level?.id,
		radius,
		externalRadius,
		useThreshold,
		priority,
		sphereRadius,
		index.sourcesGeneration ?? 0,
		box.minX,
		box.minY,
		box.maxX,
		box.maxY
	].join('|');
	const elevation = origin.elevation ?? 0;
	const sourceKey = source.sourceId ? `${scene.id}|${type}|${source.sourceId}` : null;
	// numbered, so a result only ever replaces an older one on screen
	const request = ++requestCount;
	const state = sourceKey && stateOf(sourceKey);
	if (state) {
		state.latestRequest = request;
	}
	let paths = litAreas.paths.get(cacheKey);
	if (!paths) {
		const encodedInput = floorsCodec.gatherLightingInput(index, source, box);
		// an occluder's shadow swings far with each step of a source near it, so the last result would cut the wrong parts away
		const lastShown = state && workers.areWorkersReady() && !hasOccluders(volumes, type, priority, box) && state.lastShown;
		if (lastShown) {
			queueWorkerJob(sourceKey, {scene, litAreas, cacheKey, encodedInput, elevation, request, pointSource});
			return lastShown;
		}
		paths = floorsCodec.litFloors(encodedInput);
		litAreas.paths.set(cacheKey, paths);
	}
	if (state) {
		state.lastShown = {paths, elevation, request};
	}
	return {paths, elevation};
}

let requestCount = 0;

// As gather.rs picks them: volumes restricting the type, at or above the source's priority, overlapping the box.
function hasOccluders(volumes, type, priority, box) {
	const typeBit = restrictions.bitOfType(type);
	return volumes.some(volume => volume.types & typeBit && !(volume.priority < priority) && volume.minX <= box.maxX && volume.maxX >= box.minX && volume.minY <= box.maxY && volume.maxY >= box.minY);
}

// By source (its scene, type and id, which a replica keeps when it is made again): the result last shown, and its latest
// request, since only a result answering that makes it initialize again (a moving source asks every frame anyway). Cleared
// with the canvas, whose sources go with it.
const statesBySource = new Map();
function stateOf(sourceKey) {
	let state = statesBySource.get(sourceKey);
	if (!state) {
		statesBySource.set(sourceKey, (state = {lastShown: null, latestRequest: -1}));
	}
	return state;
}
const queueWorkerJob = workers.latestJobQueue({run: lightInWorkers, canRunWaiting: workers.areWorkersReady});

async function lightInWorkers(sourceKey, {scene, litAreas, cacheKey, encodedInput, elevation, request, pointSource}) {
	try {
		const paths = await workers.litFloorsInWorkers(encodedInput);
		// kept unless the scene's index moved on meanwhile (a wall, region or door changed): then the sources are lit again
		if (litAreasCacheByScene.get(scene) === litAreas) {
			litAreas.paths.set(cacheKey, paths);
			// an older result than the one shown (the source came back to a cached position) would jump it backwards
			const state = stateOf(sourceKey);
			if (request > (state.lastShown?.request ?? -1)) {
				state.lastShown = {paths, elevation, request};
			}
		}
		if (statesBySource.get(sourceKey)?.latestRequest === request) {
			redrawWhenStill(sourceKey, request, pointSource);
		}
	} catch (error) {
		logs.error('the workers failed; lighting and meshing on the main thread', error);
		workers.stopWorkers();
	}
}

// The source is made again on the next frame and finds its result in the cache. While its token animates core initializes it
// every frame anyway, so then only once the animation ends, if nothing asked since.
function redrawWhenStill(sourceKey, request, pointSource) {
	const redraw = () => pointSource && shapeValidity.markSourceChanged(pointSource);
	const animations = pointSource?.object?.animationContexts;
	if (!animations?.size) {
		redraw();
		return;
	}
	const animationsEnded = [...animations.values()].map(context => context.chain.at(-1)?.promise ?? context.promise);
	Promise.all(animationsEnded).then(() => {
		if (statesBySource.get(sourceKey)?.latestRequest === request) {
			redraw();
		}
	});
}

export function install() {
	Hooks.on('canvasTearDown', () => statesBySource.clear());
}
