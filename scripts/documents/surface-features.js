// Define Occlusion, Define Exposure and Define Culling (region/surface-features.js): what only core's surfaces do, each its own behavior, given
// to core with the region's faces (region/barrier/core-surfaces.js).

import * as constants from '../constants.js';

export const OCCLUSION_BEHAVIOR_TYPE = 'f2e-grid-enhancements.occlusion';
export const EXPOSURE_BEHAVIOR_TYPE = 'f2e-grid-enhancements.exposure';
export const CULLING_BEHAVIOR_TYPE = 'f2e-grid-enhancements.culling';

// The core surface field each behavior turns on.
const FEATURES_BY_TYPE = {[OCCLUSION_BEHAVIOR_TYPE]: 'occlusion', [EXPOSURE_BEHAVIOR_TYPE]: 'exposure', [CULLING_BEHAVIOR_TYPE]: 'culling'};

export const isSurfaceFeatureBehavior = behavior => Object.hasOwn(FEATURES_BY_TYPE, behavior.type);

// Each enabled one on the region ({behavior, feature, bottom, top}). Inactive regions (hidden, or attached to a hidden token)
// have none, as core treats their surfaces.
export function regionSurfaceFeatures(region) {
	if (!region.active) {
		return constants.EMPTY_ARRAY;
	}
	const features = [];
	for (const behavior of region.behaviors) {
		if (!behavior.disabled && isSurfaceFeatureBehavior(behavior)) {
			features.push({behavior, feature: FEATURES_BY_TYPE[behavior.type], bottom: behavior.system.bottom, top: behavior.system.top});
		}
	}
	return features.length ? features : constants.EMPTY_ARRAY;
}
