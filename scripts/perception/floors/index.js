import * as caches from '../../cache.js';
import * as floorsCodec from '../../crate/floors-codec.js';
import * as sceneStore from '../../crate/scene-store.js';
import * as sourceUpload from '../../crate/source-upload.js';
import * as documentChanges from '../../documents/document-changes.js';
import * as restrictions from '../../documents/restrictions.js';
import * as shapeValidity from '../shape-validity.js';
import * as workers from './workers.js';

// Every top or bottom barrier (a region face with a core surface or a Define Barrier
// on it) is a floor, a roof's faces sloped (geometry/roof.js), and at each point of the map the floor shown is the highest
// one there at or below the source, else the base floor: the lowest bottom of the source's level and the levels it sees (at or
// below the source), or the source's own height when none has one. A level is no floor of its own: upper floors are the regions
// that give one, so a source sees down through every level it sees to the lowest, as the raycast's rays do.
// A roof face counts whole while the source is above its plane (it sees the face's top side, even where that rises above it, as one sees a roof sloping toward one); a flat floor's plane is level, so for it
// that is the same as being at or below the source.
// A floor point is lit when a ray from the source to it gets through, by the raycast's barrier rules:
// every barrier between the source and the floor, walls with their elevations, region sides and faces, casts its shadow on it,
// projected from the source. Floors themselves cast shadows on the floors below them. On a sloped floor every shadow is still
// the barrier projected from the source, only onto the floor's plane, so shadows stay polygons.
//
// The floors and the barriers seen from the source are gathered from the scene store (wasm/src/floors/gather.rs) and lit there, or in
// the workers while they are up, each source keeping its last result until its new one is ready.

// Kept while the scene's geometry and doors stay the same (documents/document-changes.js): core makes every light's shape
// again whenever lighting is refreshed, most of them unchanged.
const litAreasCacheByScene = new WeakMap();

// The lit floors as the crate's encoded path list (a count, then each path's point count and coordinates), shared with the
// cache: don't change it. With the workers up, a source with a sourceId is lit in them, and until its new result is ready it
// keeps the last one it had (the first time, or with an occluder in its box, it is lit here at once). Throws when the module has not loaded, so the visualizer
// uses core's sweep.
export function encodedLitFloors(source, box) {
	const {scene, origin, type, level, radius = Infinity, externalRadius = 0, useThreshold = true, priority = 0, sphereRadius = radius, pointSource} = source;
	const index = sceneStore.getSceneIndex(scene);
	// the source volumes restricting the source's type occlude its floors (wasm/src/floors/occluders.rs)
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
	const sourceKey = source.sourceId ? `${scene.id}|${type}|${source.sourceId}` : null;
	// numbered, so a result only ever replaces an older one on screen
	const request = ++requestCount;
	if (sourceKey) {
		latestRequestBySource.set(sourceKey, request);
	}
	let paths = litAreas.paths.get(cacheKey);
	if (!paths) {
		const encodedInput = floorsCodec.gatherLightingInput(index, source, box);
		// an occluder's shadow swings far with each step of a source near it, so the last result would cut the wrong parts away
		const lastShown = sourceKey && workers.areFloorsWorkersReady() && !hasOccluders(volumes, type, priority, box) && lastShownBySource.get(sourceKey);
		if (lastShown) {
			queueWorkerJob(sourceKey, {scene, litAreas, cacheKey, encodedInput, request, pointSource});
			return lastShown.paths;
		}
		paths = floorsCodec.litFloors(encodedInput);
		litAreas.paths.set(cacheKey, paths);
	}
	if (sourceKey) {
		lastShownBySource.set(sourceKey, {paths, request});
	}
	return paths;
}

let requestCount = 0;

// As gather.rs picks them: volumes restricting the type, at or above the source's priority, overlapping the box.
function hasOccluders(volumes, type, priority, box) {
	const typeBit = restrictions.bitOfType(type);
	return volumes.some(volume => volume.types & typeBit && !(volume.priority < priority) && volume.minX <= box.maxX && volume.maxX >= box.minX && volume.minY <= box.maxY && volume.maxY >= box.minY);
}

const lastShownBySource = new Map();
// A source that asks again before its result arrives (one moving: core initializes it every frame) shows the newest result on
// its next request anyway, so only a result answering a source's latest request makes it initialize again.
const latestRequestBySource = new Map();
// One running per source and the newest waiting; older waiting ones are dropped, since only the latest matters.
const jobsBySource = new Map();

function queueWorkerJob(sourceKey, task) {
	let job = jobsBySource.get(sourceKey);
	if (!job) {
		jobsBySource.set(sourceKey, (job = {running: false, next: null}));
	}
	if (job.running) {
		job.next = task;
		return;
	}
	runJob(sourceKey, job, task);
}

async function runJob(sourceKey, job, {scene, litAreas, cacheKey, encodedInput, request, pointSource}) {
	job.running = true;
	try {
		const paths = await workers.litFloorsInWorkers(encodedInput);
		// kept unless the scene's index moved on meanwhile (a wall, region or door changed): then the sources are lit again
		if (litAreasCacheByScene.get(scene) === litAreas) {
			litAreas.paths.set(cacheKey, paths);
			// the stand-in only when this answers a newer request than the one shown: a source that came back meanwhile to a
			// position already in the cache shows that, and this older shape put in its place would jump it backwards
			if (request > (lastShownBySource.get(sourceKey)?.request ?? -1)) {
				lastShownBySource.set(sourceKey, {paths, request});
			}
		}
		if (latestRequestBySource.get(sourceKey) === request) {
			redrawWhenStill(sourceKey, request, pointSource);
		}
	} catch (error) {
		console.error('f2e-grid-enhancements | the floor lighting workers failed; lighting on the main thread', error);
		workers.floorsWasm.workers = false;
	} finally {
		job.running = false;
		const waitingTask = job.next;
		job.next = null;
		if (waitingTask && workers.areFloorsWorkersReady()) {
			runJob(sourceKey, job, waitingTask);
		}
	}
}

// A source whose new floor lighting arrived is made again on the next frame and finds its result in the cache (or its latest,
// while it moves on); its shape alone changes, so nothing else is made again. While its token animates, core initializes the
// source again every frame, which picks up this result, so it is only made again for it (once the animation is over) if
// nothing asked for the source since.
function redrawWhenStill(sourceKey, request, pointSource) {
	const redraw = () => pointSource && shapeValidity.markSourceChanged(pointSource);
	const animations = pointSource?.object?.animationContexts;
	if (!animations?.size) {
		redraw();
		return;
	}
	const animationsEnded = [...animations.values()].map(context => context.chain.at(-1)?.promise ?? context.promise);
	Promise.all(animationsEnded).then(() => {
		if (latestRequestBySource.get(sourceKey) === request) {
			redraw();
		}
	});
}
