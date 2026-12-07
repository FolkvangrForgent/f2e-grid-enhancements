// Which sources need their shapes made again in 3D mode, answered to core's _couldShapesChange (perception/sources.js) so
// core's frequent requests to initialize every source cost little. A shape changes with its own data, with a barrier,
// darkness or priority light changing within its bounds, when its floor lighting arrives, or with everything (mode switched,
// level changed). Its geometry alone changes when its mesh arrives.
//
// - with the source's own data (core's changes), which the source sees itself;
// - with a barrier changing within its reach: a barrier outside its shape's bounds can neither cut it nor, taken away, open it
//   up (a barrier that limited it lies on its edge), so only the sources whose shapes reach where the barrier is or was are
//   made again, a vision source by its line of sight;
// - with a darkness or priority light changing within its reach, since their volumes cut it (documents/source-volumes.js);
// - when its floor lighting arrives from the workers (floors/index.js);
// - with everything else (the mode switched, a level changed), for every source.
//
// Each change is numbered and kept with where it happened; a source remembers the number it was last made at, and is made
// again when a later change reaches it. Changes are passed to core as its perception flags, so they are applied, with
// whatever else core asks for, on the next frame: by then the hooks have told the scene store of the change
// (documents/document-changes.js).

import * as mode from './mode.js';

// so a barrier lying along a shape's edge, or a straight one with no width, still intersects
const BOUNDS_PADDING = 2;
// a source last made before the oldest kept change is made again
const MAX_CHANGES = 512;

const SENSE_BY_SOURCE_TYPE = {light: 'lighting', darkness: 'lighting', sight: 'vision', sound: 'sounds'};
export const EVERY_SENSE = Object.freeze({lighting: true, vision: true, sounds: true});

let changeCount = 0;
let everythingChangedAt = 0;
// {number, rectangles (null: everywhere), senses}, oldest first
const changes = [];
const madeAtBySource = new WeakMap();
const sourcesToMakeAgain = new WeakSet();

const senseOf = source => SENSE_BY_SOURCE_TYPE[source.constructor.sourceType];

function requestInitialization(senses) {
	if (!globalThis.canvas?.ready) {
		return;
	}
	const flags = {};
	if (senses.lighting) {
		flags.initializeLightSources = true;
	}
	if (senses.vision) {
		flags.initializeVision = true;
	}
	if (senses.sounds) {
		flags.initializeSounds = true;
	}
	canvas.perception.update(flags);
}

// rectangles: where something changed, in plan (null: everywhere); senses: which kinds of source it can change.
export function markChanged(rectangles, senses) {
	if (!mode.isActive()) {
		return;
	}
	changes.push({number: ++changeCount, rectangles: rectangles && withReachOfCuttingSources(rectangles), senses});
	if (changes.length > MAX_CHANGES) {
		changes.shift();
	}
	requestInitialization(senses);
}

export function markEverythingChanged() {
	everythingChangedAt = ++changeCount;
	requestInitialization(EVERY_SENSE);
}

export function markSourceChanged(source) {
	sourcesToMakeAgain.add(source);
	requestInitialization({[senseOf(source)]: true});
}

// Called once a source's shape is made.
export function recordShapeMade(source) {
	madeAtBySource.set(source, changeCount);
	sourcesToMakeAgain.delete(source);
}

export function needsNewShape(source) {
	const madeAt = madeAtBySource.get(source);
	if (madeAt === undefined || madeAt < everythingChangedAt || sourcesToMakeAgain.has(source)) {
		return true;
	}
	if (changes.length && madeAt < changes[0].number - 1) {
		return true;
	}
	const sense = senseOf(source);
	for (let index = changes.length - 1; index >= 0 && changes[index].number > madeAt; index--) {
		const {rectangles, senses} = changes[index];
		if (senses[sense] && (!rectangles || reaches(source, rectangles))) {
			return true;
		}
	}
	return false;
}

// Reach

const rangeOf = source => {
	const {x, y} = source.data ?? {};
	const radius = source.radius ?? source.data?.radius;
	return Number.isFinite(x) && Number.isFinite(y) && radius > 0 ? new PIXI.Rectangle(x - radius, y - radius, 2 * radius, 2 * radius) : null;
};

// An empty shape falls back to the source's range, which removing a barrier can open up. Null: always made again.
function boundsOf(source) {
	const polygon = source.constructor.sourceType === 'sight' ? source.los : source.shape;
	if (polygon?.points?.length >= 6) {
		return polygon instanceof foundry.canvas.geometry.PointSourcePolygon ? polygon.bounds : polygon.getBounds();
	}
	return rangeOf(source);
}

function reaches(source, rectangles) {
	const bounds = boundsOf(source)?.clone().pad(BOUNDS_PADDING);
	return !bounds || rectangles.some(rectangle => rectangle.clone().pad(BOUNDS_PADDING).intersects(bounds));
}

// A darkness or priority light cuts the sources around it, so a change within its reach widens to its range, transitively.
function withReachOfCuttingSources(rectangles) {
	const cutting = [...canvas.effects.darknessSources, ...[...canvas.effects.lightSources].filter(source => source.data?.priority > 0)];
	const widened = [...rectangles];
	const added = new Set();
	let isWidened = true;
	while (isWidened) {
		isWidened = false;
		for (const source of cutting) {
			if (added.has(source) || !reaches(source, widened)) {
				continue;
			}
			added.add(source);
			const range = rangeOf(source);
			if (range) {
				widened.push(range);
				isWidened = true;
			}
		}
	}
	return widened;
}

// Where barriers are and were

const wallBounds = ({c: [x0, y0, x1, y1]}) => new PIXI.Rectangle(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));

// so a moved or deleted barrier still gives where it was
const lastSeenBoundsByDocument = new WeakMap();
export function rememberBarrierBounds(scene) {
	for (const wall of scene?.walls ?? []) {
		lastSeenBoundsByDocument.set(wall, wallBounds(wall));
	}
	for (const region of scene?.regions ?? []) {
		lastSeenBoundsByDocument.set(region, region.bounds);
	}
}

export function barrierBounds(document) {
	const current = document.documentName === 'Wall' ? wallBounds(document) : document.bounds;
	const prior = lastSeenBoundsByDocument.get(document);
	lastSeenBoundsByDocument.set(document, current);
	return prior ? [current, prior] : [current];
}
