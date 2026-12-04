// Which sources need their shapes made again, in 3D mode. Core asks every source to initialize again for many reasons (any
// wall or door change, a source with edges changing, the view changing); each source then asks here, through
// _couldShapesChange (perception/sources.js), whether its shape could have changed, and keeps it when not. A shape changes:
//
// - with the source's own data (core's changes), which the source sees itself;
// - with a barrier changing within its reach: a barrier outside its shape's bounds can neither cut it nor, taken away, open it
//   up (a barrier that limited it lies on its edge), so only the sources whose shapes reach where the barrier is or was are
//   made again, a vision source by its line of sight;
// - with a darkness or priority light changing within its reach, since their volumes cut it (documents/source-volumes.js);
// - when its floor lighting arrives from the workers (floors/index.js);
//
// and its geometry alone is made again when its mesh arrives from the workers (visualizer/mesh.js);
// - with everything else (the mode switched, a level changed), for every source.
//
// Each change is numbered and kept with where it happened; a source remembers the number it was last made at, and is made
// again when a later change reaches it. Changes are passed to core as its perception flags, so they are applied, with
// whatever else core asks for, on the next frame: by then the hooks have told the scene store of the change
// (documents/document-changes.js).

import * as mode from './mode.js';

// a little room, so a barrier lying along a shape's edge counts
const PADDING = 2;
// changes kept; a source last made before the oldest is made again
const MAX_CHANGES = 512;

const SENSE_BY_SOURCE_TYPE = {light: 'lighting', darkness: 'lighting', sight: 'vision', sound: 'sounds'};
export const EVERY_SENSE = Object.freeze({lighting: true, vision: true, sounds: true});

let changeCount = 0;
// the number of the last change to everything
let everythingChangedAt = 0;
// {number, rectangles (null: everywhere), senses}, oldest first
const changes = [];
const madeAtBySource = new WeakMap();
const sourcesToMakeAgain = new WeakSet();
const geometriesToMakeAgain = new WeakSet();

const senseOf = source => SENSE_BY_SOURCE_TYPE[source.constructor.sourceType];

// The flags that make core initialize the sources of these senses again on the next frame.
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

const shapeOf = source => (source.constructor.sourceType === 'sight' ? source.los : source.shape);

const rangeOf = source => {
	const {x, y} = source.data ?? {};
	const radius = source.radius ?? source.data?.radius;
	return Number.isFinite(x) && Number.isFinite(y) && radius > 0 ? new PIXI.Rectangle(x - radius, y - radius, 2 * radius, 2 * radius) : null;
};

// Its shape's bounds; for one with an empty shape (all of it cut away), its range's, which a barrier taken away from within it
// can open up. Null when it has neither (it is made in any case).
function boundsOf(source) {
	const polygon = shapeOf(source);
	if (polygon?.points?.length >= 6) {
		return polygon instanceof foundry.canvas.geometry.PointSourcePolygon ? polygon.bounds : polygon.getBounds();
	}
	return rangeOf(source);
}

// Rectangles are compared with room around them both: a barrier lying along a shape's edge counts, and a straight one (a
// rectangle with no width or height) would otherwise intersect nothing.
function reaches(source, rectangles) {
	const bounds = boundsOf(source)?.clone().pad(PADDING);
	return !bounds || rectangles.some(rectangle => rectangle.clone().pad(PADDING).intersects(bounds));
}

// A darkness or a priority light cuts other sources by its volume, where its rays reach, so a barrier changing where one
// reaches can change the sources around it, out to its range: each one the rectangles reach adds its range to them, until no
// more do (a priority light can change where a darkness reaches, which changes the lights around that).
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

const segmentBounds = (a, b) => new PIXI.Rectangle(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const wallBounds = wall => segmentBounds({x: wall.c[0], y: wall.c[1]}, {x: wall.c[2], y: wall.c[3]});

// Each wall's and region's bounds when last seen, so one moved or deleted still gives where it was.
const boundsByDocument = new WeakMap();
export function rememberBarrierBounds(scene) {
	for (const wall of scene?.walls ?? []) {
		boundsByDocument.set(wall, wallBounds(wall));
	}
	for (const region of scene?.regions ?? []) {
		boundsByDocument.set(region, region.bounds);
	}
}

// where the wall or region is and where it was
export function barrierBounds(document) {
	const current = document.documentName === 'Wall' ? wallBounds(document) : document.bounds;
	const prior = boundsByDocument.get(document);
	boundsByDocument.set(document, current);
	return prior ? [current, prior] : [current];
}
