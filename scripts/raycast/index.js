// API.md documents the options and results.
//
// Exact ties: anything exactly at the ray's elevation is settled by `elevationBias`, the ray lying a hair above it
// ('above') or below it ('below') all along, so A -> B and B -> A agree. An inclusive region top reaches a hair above
// that. A point exactly on an outline is moved a hair along the ray, then a smaller hair to its positive side.
// Crossings exactly at the start of the tested range are left out; those exactly at its end are kept.

import * as levelDocuments from '../documents/levels.js';
import * as restrictions from '../documents/restrictions.js';
import * as sourceVolumes from '../documents/source-volumes.js';
import * as query from './query.js';

const barrierHit = hit => ({t: hit.t, point: hit.point, normal: hit.normal, blocked: hit.blocking, document: hit.document, barrier: hit.barrier});

// region crossings with nothing restricting this type are not barriers
const barrierHits = hits => hits.filter(hit => hit.barrier).map(barrierHit);

function barrierQueryOptions(options) {
	const {walls = true, regions = true} = options.hits ?? {};
	return {...options, containing: false, hits: {walls, regions}, allBarriers: true};
}

export function raycastBarriers(scene, origin, destination, options = {}) {
	return barrierHits(query.runQuery(scene, origin, destination, barrierQueryOptions(options)));
}

// Each of many rays ([origin, destination] each), with the same options: one call into the crate for them all. API.md.
export function raycastBarriersBatch(scene, rays, options = {}) {
	return query.runQueryBatch(scene, rays, barrierQueryOptions(options)).map(barrierHits);
}

const ONLY_REGIONS = {regions: true};
const ONLY_TOKENS = {tokens: true};

// An end of the tested range inside the volume has no surface there, so no normal.
const spanEnd = hit => ({t: hit.t, point: hit.point, normal: hit.inside ? null : hit.normal});

// A document's volumes may overlap or touch (a region on several levels), so its stretches are joined while any of them
// holds the ray. A crossing with no inside (a flat region) is a span whose ends meet.
function spansOf(hits, type) {
	const openSpansByDocument = new Map();
	const spans = [];
	for (const hit of hits) {
		if (hit.type !== type) {
			continue;
		}
		const {document} = hit;
		if (hit.entering === undefined) {
			const end = spanEnd(hit);
			spans.push({document, enter: end, exit: end, startsInside: false, endsInside: false});
			continue;
		}
		let state = openSpansByDocument.get(document);
		if (hit.entering) {
			if (state) {
				state.nestingDepth++;
			} else {
				state = {nestingDepth: 1, span: {document, enter: spanEnd(hit), exit: null, startsInside: hit.inside === 'origin', endsInside: false}};
				openSpansByDocument.set(document, state);
				spans.push(state.span);
			}
			continue;
		}
		if (!state) {
			continue;
		}
		if (--state.nestingDepth) {
			continue;
		}
		state.span.exit = spanEnd(hit);
		state.span.endsInside = hit.inside === 'destination';
		openSpansByDocument.delete(document);
	}
	// every volume holding the range end has an exit there (Query#addVolumesContaining); this only guards against rounding
	return spans.filter(span => span.exit);
}

function spanQueryOptions(options, hits) {
	const {elevationBias = 'above', activeLevels, range} = options;
	return {elevationBias, activeLevels, range, useThreshold: false, containing: true, hits};
}

export function raycastRegions(scene, origin, destination, options = {}) {
	return spansOf(query.runQuery(scene, origin, destination, spanQueryOptions(options, ONLY_REGIONS)), 'region');
}

export function raycastRegionsBatch(scene, rays, options = {}) {
	return query.runQueryBatch(scene, rays, spanQueryOptions(options, ONLY_REGIONS)).map(hits => spansOf(hits, 'region'));
}

export function raycastTokens(scene, origin, destination, options = {}) {
	return spansOf(query.runQuery(scene, origin, destination, spanQueryOptions(options, ONLY_TOKENS)), 'token');
}

export function raycastTokensBatch(scene, rays, options = {}) {
	return query.runQueryBatch(scene, rays, spanQueryOptions(options, ONLY_TOKENS)).map(hits => spansOf(hits, 'token'));
}

// Every light, darkness and sound source with a document, on every level (documents/source-volumes.js). Callers pick the ones
// they want from each span's kind, priority, source and document.
export function raycastSources(scene, origin, destination, options = {}) {
	const {elevationBias = 'above', range} = options;
	return query.runSourceQuery(scene, origin, destination, {elevationBias, range});
}

export function raycastSourcesBatch(scene, rays, options = {}) {
	const {elevationBias = 'above', range} = options;
	return query.runSourceQueryBatch(scene, rays, {elevationBias, range});
}

// Not part of the API. Takes raycastBarriers' options, plus:
// - `level`: the level the ray is on, standing for activeLevels (it and the levels it sees) when that is not given;
// - `sources`: false leaves sources out (they only stop sight, light and darkness);
// - `priority`: sources below it are left out.
// A source's boundary stops the ray one way, as core's source edges do: going in with edgeDirectionMode NORMAL, going out with
// REVERSED, either way with BOTH; not where the tested range starts or ends inside it.
export function blocks(scene, origin, destination, options = {}) {
	const {sources = true, priority = -Infinity, edgeRestrictionType = 'move', edgeDirectionMode = CONST.EDGE_DIRECTION_MODES.NORMAL, elevationBias, range, stop = false, level} = options;
	const activeLevels = options.activeLevels ?? levelDocuments.levelConnectedIdentifiers(level, true);
	const stops = raycastBarriers(scene, origin, destination, {...options, activeLevels, stop})
		.filter(hit => hit.blocked)
		.map(({t, point}) => ({t, point}));
	if (!sources || !(restrictions.bitOfType(edgeRestrictionType) & sourceVolumes.SOURCE_TYPES_MASK)) {
		return stops;
	}
	// with `stop`, only what is nearer than the barrier that stops the ray matters
	const sourceRange = {min: range?.min ?? 0, max: stop && stops.length ? stops[0].t : (range?.max ?? 1)};
	const directionModes = CONST.EDGE_DIRECTION_MODES;
	for (const span of query.runSourceQuery(scene, origin, destination, {restricting: {edgeRestrictionType, priority}, elevationBias, range: sourceRange})) {
		if (edgeDirectionMode !== directionModes.REVERSED && !span.startsInside) {
			stops.push({t: span.enter.t, point: span.enter.point});
		}
		if (edgeDirectionMode !== directionModes.NORMAL && !span.endsInside) {
			stops.push({t: span.exit.t, point: span.exit.point});
		}
	}
	return stops.sort((first, second) => first.t - second.t);
}

// The first stop of blocks, worked out in one WebAssembly call (raycast/query.js runBlockQuery), as is every check below.
export const firstBlock = (scene, origin, destination, options = {}) => query.runBlockQuery(scene, [[origin, destination]], options)[0];

export const isBlocked = (scene, origin, destination, options = {}) => firstBlock(scene, origin, destination, options) !== null;

// For many rays with the same options ([origin, destination] each), in one call.
export const firstBlocks = query.runBlockQuery;

// Whether some ray gets through, stopping at the first that does.
export function isAnyUnblocked(scene, rays, options = {}) {
	if (!rays.length) {
		return false;
	}
	const results = query.runBlockQuery(scene, rays, options, 'not blocked');
	return results.at(-1) === null;
}
