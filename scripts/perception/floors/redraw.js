import * as mode from '../mode.js';

// A source whose new floor lighting arrived is initialized again and finds its result in the cache (or its latest, while it
// moves on). In 3D mode that is the source alone, with the data it has: shapes are swept without other sources' edges, a
// darkness or priority light cutting the others by its volume, which its floors leave as it is, so nothing else needs to be
// made again, and lighting and vision are only drawn again. Otherwise it goes through the placeable it belongs to, whose
// per-source methods also initialize every other source when this one's edges cut them; a source with no placeable to go
// through (or none given) makes every source initialize again.
const sourcesToRedraw = new Set();
let isEverySourceToRedraw = false;
let isRedrawQueued = false;

export function redrawSourceNextFrame(pointSource) {
	if (pointSource) {
		sourcesToRedraw.add(pointSource);
	} else {
		isEverySourceToRedraw = true;
	}
	if (isRedrawQueued) {
		return;
	}
	isRedrawQueued = true;
	requestAnimationFrame(() => {
		isRedrawQueued = false;
		const pointSources = [...sourcesToRedraw];
		sourcesToRedraw.clear();
		let isEverySource = isEverySourceToRedraw;
		isEverySourceToRedraw = false;
		if (!canvas?.ready) {
			return;
		}
		if (!isEverySource && mode.isActive()) {
			redrawInPlace(pointSources);
			return;
		}
		if (!isEverySource) {
			isEverySource = !pointSources.every(initializeThroughPlaceable);
		}
		if (isEverySource) {
			canvas.perception.update({initializeVision: true, initializeLighting: true});
		}
	});
}

// Each source still in its collection initialized with its own data (its origin kept), then drawn again.
function redrawInPlace(pointSources) {
	const flags = {};
	for (const pointSource of pointSources) {
		if (pointSource.effectsCollection?.get(pointSource.sourceId) !== pointSource) {
			continue;
		}
		pointSource.initialize();
		if (pointSource instanceof foundry.canvas.sources.PointSoundSource) {
			flags.refreshSounds = true;
		} else {
			flags.refreshLighting = flags.refreshVision = true;
		}
	}
	if (Object.keys(flags).length) {
		canvas.perception.update(flags);
	}
}

// The placeable gives the source its data again, but the source keeps the origin it has: something other than the placeable
// can have moved it (a token's vision and light moved by Token Lean to peek around a corner), and redrawing it at the
// placeable's own origin would throw it back there, whose new floor lighting would then be redrawn again.
function initializeKeepingOrigin(placeable, pointSource, initialize, getData) {
	const {x, y} = pointSource.data ?? {};
	const ownGetData = placeable[getData];
	if (typeof ownGetData !== 'function' || !Number.isFinite(x) || !Number.isFinite(y)) {
		return placeable[initialize]();
	}
	const hadOwnGetData = Object.hasOwn(placeable, getData);
	placeable[getData] = (...args) => ({...ownGetData.apply(placeable, args), x, y});
	try {
		return placeable[initialize]();
	} finally {
		if (hadOwnGetData) {
			placeable[getData] = ownGetData;
		} else {
			delete placeable[getData];
		}
	}
}

// False when the source has no placeable that can initialize it (a destroyed one, or a source of another kind).
function initializeThroughPlaceable(pointSource) {
	const placeable = pointSource.object;
	if (!placeable || placeable.destroyed) {
		return false;
	}
	const {PointVisionSource, PointLightSource, PointDarknessSource, PointSoundSource} = foundry.canvas.sources;
	if (pointSource instanceof PointVisionSource && placeable.initializeVisionSource) {
		initializeKeepingOrigin(placeable, pointSource, 'initializeVisionSource', '_getVisionSourceData');
	} else if ((pointSource instanceof PointLightSource || pointSource instanceof PointDarknessSource) && placeable.initializeLightSource) {
		initializeKeepingOrigin(placeable, pointSource, 'initializeLightSource', '_getLightSourceData');
	} else if (pointSource instanceof PointSoundSource && placeable.initializeSoundSource) {
		initializeKeepingOrigin(placeable, pointSource, 'initializeSoundSource', '_getSoundSourceData');
	} else {
		return false;
	}
	return true;
}
