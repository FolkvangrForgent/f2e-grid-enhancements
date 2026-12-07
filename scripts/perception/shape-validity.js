// Which sources need their shapes made again in 3D mode, answered to core's _couldShapesChange (perception/sources.js) so
// core's frequent requests to initialize every source cost little. A shape changes with its own data, with a barrier,
// darkness or priority light changing within its bounds, when its floor lighting arrives, or with everything (mode switched,
// level changed). Its geometry alone changes when its mesh arrives.
//
// Changes are numbered and kept with where they happened; a source is made again when a change after its last one reaches
// it. They reach core as perception flags, applied on the next frame, after the hooks have updated the scene store.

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
const geometriesToMakeAgain = new WeakSet();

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

export function markGeometryChanged(source) {
	geometriesToMakeAgain.add(source);
	requestInitialization({[senseOf(source)]: true});
}

// Whether the source's geometry is to be made again, which this answers once.
export function takeGeometryChange(source) {
	return geometriesToMakeAgain.delete(source);
}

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
