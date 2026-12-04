// Raycasts run in the WebAssembly module over its copy of the scene (wasm/src/raycast/); this is their codec, writing a query
// into it and reading the results back, in the layouts wasm/src/ffi/raycast.rs reads and writes (read_query, push_hits,
// raycast_sources, read_batch). It stays here rather than in crate/ because the tests import runBlockQuery from it.

import * as buffers from '../crate/buffers.js';
import * as loaders from '../crate/loader.js';
import * as sceneStore from '../crate/scene-store.js';
import * as sourceUpload from '../crate/source-upload.js';
import * as levelDocuments from '../documents/levels.js';
import * as restrictions from '../documents/restrictions.js';
import * as sourceVolumes from '../documents/source-volumes.js';

const isValidElevation = elevation => typeof elevation === 'number' && !Number.isNaN(elevation);

const HIT_STRIDE = 18;
const HIT_TYPES = ['wall', 'region', 'token', 'attenuation'];
const INSIDE_ENDS = [undefined, 'origin', 'destination'];
const CROSSED_DIRECTIONS = ['both', 'towards', 'away'];

// The level indexes of activeLevels (ids), unknown ones left out; null for every level.
function activeLevelIndexes(index, activeLevels) {
	if (!activeLevels) {
		return null;
	}
	const levelIndexes = [];
	for (const levelId of activeLevels) {
		const levelIndex = index.levelIndexById.get(levelId);
		if (levelIndex !== undefined) {
			levelIndexes.push(levelIndex);
		}
	}
	return levelIndexes;
}

// The layout wasm/src/ffi/raycast.rs read_query_options reads.
function encodeQueryOptions(index, options, typeIndex) {
	const {
		edgeDirectionMode = CONST.EDGE_DIRECTION_MODES.NORMAL,
		elevationBias = 'above',
		useThreshold = true,
		externalRadius = 0,
		radius,
		range,
		stop = false,
		allBarriers = false,
		containing = false
	} = options;
	const {walls = false, regions = false, tokens = false} = options.hits ?? {};
	const levelIndexes = activeLevelIndexes(index, options.activeLevels);
	const encoded = [typeIndex, edgeDirectionMode, elevationBias === 'above' ? 1 : 0];
	encoded.push(useThreshold ? 1 : 0, externalRadius, radius >= 0 ? radius : NaN, range?.min ?? 0, range?.max ?? 1, stop ? 1 : 0, allBarriers ? 1 : 0, containing ? 1 : 0);
	encoded.push(walls ? 1 : 0, regions ? 1 : 0, tokens ? 1 : 0, CONFIG.Wall.thresholdAttenuationMultiplier ?? 1);
	if (levelIndexes) {
		encoded.push(levelIndexes.length, ...levelIndexes);
	} else {
		encoded.push(-1);
	}
	return encoded;
}

function checkPoints(origin, destination, label = '') {
	if (!isValidElevation(origin?.elevation)) {
		throw new TypeError(`raycast: ${label}origin.elevation must be a number`);
	}
	if (!isValidElevation(destination?.elevation)) {
		throw new TypeError(`raycast: ${label}destination.elevation must be a number`);
	}
}

// Every ray of a batch ([origin, destination] each) checked before any is cast.
function checkRays(rays) {
	if (!Array.isArray(rays)) {
		throw new TypeError('raycast: rays must be an array of [origin, destination] pairs');
	}
	for (const [position, ray] of rays.entries()) {
		checkPoints(ray?.[0], ray?.[1], `rays[${position}] `);
	}
}

function checkType(edgeRestrictionType) {
	const typeIndex = CONST.EDGE_RESTRICTION_TYPES.indexOf(edgeRestrictionType);
	if (typeIndex < 0) {
		throw new TypeError(`raycast: unknown edgeRestrictionType "${edgeRestrictionType}"`);
	}
	return typeIndex;
}

// A batch is cast in chunks of this many rays, so the buffers stay bounded however many rays are passed.
const RAYS_PER_CHUNK = 4096;

function encodeRays(rays, from, to) {
	const encoded = new Float64Array((to - from) * 6);
	for (let ray = from, offset = 0; ray < to; ray++, offset += 6) {
		const [origin, destination] = rays[ray];
		encoded[offset] = origin.x;
		encoded[offset + 1] = origin.y;
		encoded[offset + 2] = origin.elevation;
		encoded[offset + 3] = destination.x;
		encoded[offset + 4] = destination.y;
		encoded[offset + 5] = destination.elevation;
	}
	return encoded;
}

// Casts the rays chunk by chunk through a batch export (input: slot, the options, ray count, the rays; output: the ray count,
// then each ray's results, read by decodeRay from an offset, returning [results, next offset]).
function castBatch(index, rays, encodedOptions, exportName, decodeRay) {
	const results = new Array(rays.length);
	for (let from = 0; from < rays.length; from += RAYS_PER_CHUNK) {
		const to = Math.min(rays.length, from + RAYS_PER_CHUNK);
		loaders.callWasm(exports => {
			buffers.writeInputParts(exports, [index.slot, encodedOptions, to - from, encodeRays(rays, from, to)]);
			const length = exports[exportName]();
			const output = buffers.readOutput(exports, length);
			let offset = 1;
			for (let ray = from; ray < to; ray++) {
				[results[ray], offset] = decodeRay(output, offset);
			}
		});
	}
	return results;
}

function checkQuery(origin, destination, edgeRestrictionType) {
	const typeIndex = checkType(edgeRestrictionType);
	checkPoints(origin, destination);
	return typeIndex;
}

function decodeHit(output, offset, documents) {
	const hit = {
		type: HIT_TYPES[output[offset]],
		document: documents[output[offset + 1]] ?? null,
		t: output[offset + 2],
		point: {x: output[offset + 3], y: output[offset + 4], elevation: output[offset + 5]},
		normal: {x: output[offset + 6], y: output[offset + 7], z: output[offset + 8]},
		blocking: output[offset + 9] === 1,
		limited: output[offset + 10] === 1
	};
	if (output[offset + 11] >= 0) {
		hit.entering = output[offset + 11] === 1;
	}
	if (output[offset + 12]) {
		hit.inside = INSIDE_ENDS[output[offset + 12]];
	}
	if (output[offset + 13]) {
		hit.attenuated = true;
	}
	if (output[offset + 14]) {
		hit.forgiven = true;
	}
	if (output[offset + 15] >= 0) {
		hit.surface = documents[output[offset + 15]];
	}
	if (output[offset + 16] >= 0) {
		hit.barrier = {sense: output[offset + 16], direction: CROSSED_DIRECTIONS[output[offset + 17]]};
	}
	return hit;
}

// Each ray's hits ([origin, destination] each, the same options), in order: nearest first, as plain objects; `barrier` is the
// barrier that decided a wall or region hit ({sense, direction}). options are the raycasts' (API.md), plus `containing` (a hit
// for each region and token holding an end of the tested range) and `allBarriers` (also barriers the ray passes without effect).
export function runQueryBatch(scene, rays, options = {}) {
	const typeIndex = checkType(options.edgeRestrictionType ?? 'move');
	checkRays(rays);
	return castQueries(scene, rays, options, typeIndex);
}

// One ray's hits: a batch of one, with the single-ray error messages.
export function runQuery(scene, origin, destination, options = {}) {
	const typeIndex = checkQuery(origin, destination, options.edgeRestrictionType ?? 'move');
	return castQueries(scene, [[origin, destination]], options, typeIndex)[0];
}

function castQueries(scene, rays, options, typeIndex) {
	if (!rays.length) {
		return [];
	}
	const index = sceneStore.getSceneIndex(scene);
	return castBatch(index, rays, encodeQueryOptions(index, options, typeIndex), 'raycast_batch', (output, offset) => {
		const hits = new Array(output[offset]);
		for (let hit = 0; hit < hits.length; hit++) {
			hits[hit] = decodeHit(output, offset + 1 + hit * HIT_STRIDE, index.documents);
		}
		return [hits, offset + 1 + hits.length * HIT_STRIDE];
	});
}

const SPAN_STRIDE = 19;

function decodeSpanEnd(output, offset) {
	const normal = output[offset + 4] ? {x: output[offset + 5], y: output[offset + 6], z: output[offset + 7]} : null;
	return {t: output[offset], point: {x: output[offset + 1], y: output[offset + 2], elevation: output[offset + 3]}, normal};
}

// Spans through the light, darkness and sound sources (documents/source-volumes.js), by where they start: every one, or with
// `restricting` ({edgeRestrictionType, priority}) only those restricting that type at or above that priority. A null normal
// is an end of the tested range inside the volume.
// One ray's spans: a batch of one, with the single-ray error messages.
export function runSourceQuery(scene, origin, destination, options = {}) {
	checkPoints(origin, destination);
	return castSourceQueries(scene, [[origin, destination]], options)[0];
}

// Each ray's spans ([origin, destination] each, the same options), in order.
export function runSourceQueryBatch(scene, rays, options = {}) {
	checkRays(rays);
	return castSourceQueries(scene, rays, options);
}

function castSourceQueries(scene, rays, options) {
	const typeIndex = sourceTypeIndex(options.restricting);
	if (typeIndex === null) {
		return rays.map(() => []);
	}
	if (!rays.length) {
		return [];
	}
	const index = sceneStore.getSceneIndex(scene);
	const volumes = sourceUpload.uploadSourceVolumes(scene, index);
	return castBatch(index, rays, encodeSourceQueryOptions(options, typeIndex), 'raycast_sources_batch', (output, offset) => decodeSpans(output, offset, volumes, scene));
}

// -1 for every source; null when no source can restrict the type asked for.
function sourceTypeIndex(restricting) {
	if (!restricting) {
		return -1;
	}
	const typeIndex = checkType(restricting.edgeRestrictionType);
	return restrictions.bitOfType(restricting.edgeRestrictionType) & sourceVolumes.SOURCE_TYPES_MASK ? typeIndex : null;
}

// The layout wasm/src/ffi/raycast.rs read_source_query_options reads.
function encodeSourceQueryOptions({restricting, elevationBias = 'above', range}, typeIndex) {
	return [typeIndex, restricting?.priority ?? -Infinity, elevationBias === 'above' ? 1 : 0, range?.min ?? 0, range?.max ?? 1, CONFIG.Wall.thresholdAttenuationMultiplier ?? 1];
}

// A span list (wasm/src/ffi/raycast.rs push_spans) from an offset: [spans, the offset after it].
function decodeSpans(output, offset, volumes, scene) {
	const spans = new Array(output[offset]);
	for (let span = 0; span < spans.length; span++) {
		const at = offset + 1 + span * SPAN_STRIDE;
		const volume = volumes[output[at]];
		spans[span] = {
			document: volume.document,
			source: sourceVolumes.liveSourceOf(volume, scene),
			kind: volume.kind,
			priority: volume.sourcePriority,
			enter: decodeSpanEnd(output, at + 1),
			exit: decodeSpanEnd(output, at + 9),
			startsInside: output[at + 17] === 1,
			endsInside: output[at + 18] === 1
		};
	}
	return [spans, offset + 1 + spans.length * SPAN_STRIDE];
}

const BLOCK_STRIDE = 4;
const UNTIL_CODES = {'every ray': 0, blocked: 1, 'not blocked': 2};

// What first stops each ray ([origin, destination], in order): {t, point}, or null. A barrier that blocks, or a restricting light or
// darkness source's boundary crossed the way core's source edges stop a ray (sources: false leaves them out). `until` 'blocked' or
// 'not blocked' stops after the first ray that is (or is not) blocked, and the result then holds only the rays done.
// options are firstBlock's (raycast/index.js).
export function runBlockQuery(scene, rays, options = {}, until = 'every ray') {
	const {
		edgeRestrictionType = 'move',
		edgeDirectionMode = CONST.EDGE_DIRECTION_MODES.NORMAL,
		elevationBias = 'above',
		useThreshold = true,
		externalRadius = 0,
		radius,
		range,
		sources = true,
		priority = -Infinity
	} = options;
	const {walls = true, regions = true} = options.hits ?? {};
	for (const [origin, destination] of rays) {
		checkQuery(origin, destination, edgeRestrictionType);
	}
	const typeIndex = CONST.EDGE_RESTRICTION_TYPES.indexOf(edgeRestrictionType);
	const index = sceneStore.getSceneIndex(scene);
	// sources only stop sight, light and darkness, and a scene without any restricting this type needs no source work
	const typeBit = restrictions.bitOfType(edgeRestrictionType);
	const hasSources = sources && (typeBit & sourceVolumes.SOURCE_TYPES_MASK) !== 0 && sourceUpload.uploadSourceVolumes(scene, index).some(volume => volume.types & typeBit);
	const levelIndexes = activeLevelIndexes(index, options.activeLevels ?? levelDocuments.levelConnectedIdentifiers(options.level, true));
	const encoded = [index.slot, typeIndex, edgeDirectionMode, elevationBias === 'above' ? 1 : 0, useThreshold ? 1 : 0, externalRadius, radius >= 0 ? radius : NaN];
	encoded.push(range?.min ?? 0, range?.max ?? 1, walls ? 1 : 0, regions ? 1 : 0, hasSources ? 1 : 0, priority, CONFIG.Wall.thresholdAttenuationMultiplier ?? 1, UNTIL_CODES[until]);
	if (levelIndexes) {
		encoded.push(levelIndexes.length, ...levelIndexes);
	} else {
		encoded.push(-1);
	}
	encoded.push(rays.length);
	for (const [origin, destination] of rays) {
		encoded.push(origin.x, origin.y, origin.elevation, destination.x, destination.y, destination.elevation);
	}
	return loaders.callWasm(exports => {
		buffers.writeInput(exports, encoded);
		const length = exports.raycast_blocks();
		const output = buffers.readOutput(exports, length);
		const results = new Array(length / BLOCK_STRIDE);
		for (let ray = 0; ray < results.length; ray++) {
			const offset = ray * BLOCK_STRIDE;
			const t = output[offset];
			results[ray] = Number.isNaN(t) ? null : {t, point: {x: output[offset + 1], y: output[offset + 2], elevation: output[offset + 3]}};
		}
		return results;
	});
}
