// In 3D mode a source's shape depends only on the barriers within it: a barrier outside its shape's bounds can neither cut it
// nor, taken away, open it up (a barrier that limited it lies on its edge). So a barrier change initializes again only the
// sources whose shapes reach where the barrier is or was, a vision source by its line of sight; the others keep their shapes,
// and lighting, vision and sounds are only drawn again.

// a little room, so a barrier lying along a shape's edge counts
const PADDING = 2;

const shapeOf = source => (source instanceof foundry.canvas.sources.PointVisionSource ? source.los : source.shape);

// Its shape's bounds; for one with an empty shape (all of it cut away), its range's, which a barrier taken away from within it
// can open up. Null when it has neither (it is made in any case).
function boundsOf(source) {
	const polygon = shapeOf(source);
	if (polygon?.points?.length >= 6) {
		return polygon.getBounds();
	}
	return rangeOf(source);
}

// Rectangles are compared with room around them both: a barrier lying along a shape's edge counts, and a straight one (a
// rectangle with no width or height) would otherwise intersect nothing.
function reaches(source, rectangles) {
	const bounds = boundsOf(source)?.pad(PADDING);
	return !bounds || rectangles.some(rectangle => rectangle.clone().pad(PADDING).intersects(bounds));
}

const rangeOf = source => {
	const {x, y, radius} = source.data ?? {};
	return Number.isFinite(x) && Number.isFinite(y) && radius > 0 ? new PIXI.Rectangle(x - radius, y - radius, 2 * radius, 2 * radius) : null;
};

// A darkness or a priority light cuts other sources by its volume, where its rays reach (documents/source-volumes.js), so a
// barrier changing where one reaches can change the sources around it, out to its range: each one the rectangles reach adds its
// range to them, until no more do (a priority light can change where a darkness reaches, which changes the lights around that).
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

// rectangles: where barriers changed, in plan (null: everywhere); the senses say which kinds of source they cut. Done on the
// next frame, as core's perception update is, with every change asked for until then: a wall's edge changes inside the
// document's own handler, before the hooks that tell the scene store (documents/document-changes.js), so the sources must
// wait for that to be made with the barrier as it now is.
const pending = {lighting: null, vision: null, sounds: null};
let isQueued = false;

export function redrawSourcesNear(rectangles, senses) {
	for (const sense of Object.keys(pending)) {
		if (!senses[sense]) {
			continue;
		}
		const kept = pending[sense];
		// null for everywhere stays everywhere
		pending[sense] = kept === undefined || !rectangles ? undefined : [...(kept ?? []), ...rectangles];
	}
	if (!isQueued) {
		isQueued = true;
		requestAnimationFrame(redrawPending);
	}
}

const collectionsOf = {
	lighting: () => [canvas.effects.lightSources, canvas.effects.darknessSources],
	vision: () => [canvas.effects.visionSources],
	sounds: () => [canvas.sounds.sources]
};

// pending[sense]: null when not asked for, undefined for everywhere, else the rectangles
function redrawPending() {
	isQueued = false;
	const asked = {...pending};
	for (const sense of Object.keys(pending)) {
		pending[sense] = null;
	}
	if (!globalThis.canvas?.ready) {
		return;
	}
	const flags = {refreshVision: true};
	for (const [sense, changed] of Object.entries(asked)) {
		if (changed === null) {
			continue;
		}
		const rectangles = changed && withReachOfCuttingSources(changed);
		flags[sense === 'sounds' ? 'refreshSounds' : 'refreshLighting'] = true;
		for (const collection of collectionsOf[sense]()) {
			for (const source of collection) {
				// the global light's shape is the whole scene, walls or not
				if (source instanceof foundry.canvas.sources.GlobalLightSource) {
					continue;
				}
				if (!rectangles || reaches(source, rectangles)) {
					source.initialize();
				}
			}
		}
	}
	canvas.perception.update(flags);
}

// Runs callback while perception's requests to initialize every source are dropped (its refreshes kept), for core code that
// asks for them on a barrier change that redrawSourcesNear then handles.
const INITIALIZING_FLAGS = ['initializeLighting', 'initializeLightSources', 'initializeVision', 'initializeSounds', 'initializeDarknessSources'];
export function withoutInitializingEverySource(callback) {
	const perception = canvas.perception;
	const hadOwnUpdate = Object.hasOwn(perception, 'update');
	const ownUpdate = perception.update;
	perception.update = (flags, ...args) => {
		const kept = {...flags};
		for (const flag of INITIALIZING_FLAGS) {
			delete kept[flag];
		}
		return ownUpdate.call(perception, kept, ...args);
	};
	try {
		return callback();
	} finally {
		if (hadOwnUpdate) {
			perception.update = ownUpdate;
		} else {
			delete perception.update;
		}
	}
}

const segmentBounds = (a, b) => new PIXI.Rectangle(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
export const edgeBounds = edge => segmentBounds(edge.a, edge.b);
export const wallBounds = wall => segmentBounds({x: wall.c[0], y: wall.c[1]}, {x: wall.c[2], y: wall.c[3]});

// Each region's bounds when last seen, so a region moved or deleted still gives where it was.
const boundsByRegion = new WeakMap();
export function rememberRegionBounds(scene) {
	for (const region of scene?.regions ?? []) {
		boundsByRegion.set(region, region.bounds);
	}
}
// where the region is and where it was
export function regionBounds(region) {
	const rectangles = [region.bounds];
	const prior = boundsByRegion.get(region);
	if (prior) {
		rectangles.push(prior);
	}
	boundsByRegion.set(region, rectangles[0]);
	return rectangles;
}
