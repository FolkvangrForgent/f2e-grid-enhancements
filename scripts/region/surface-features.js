// Define Occlusion, Define Exposure and Define Culling: core's Occlusion, Reveal Elevated Surface and Cull Tokens on the
// region's top or bottom, apart from any barrier (documents/surface-features.js reads them). A Define Barrier roof on the region gives them its faces.

import * as surfaceFeatures from '../documents/surface-features.js';

const placementFields = () => {
	const {fields} = foundry.data;
	return {
		bottom: new fields.BooleanField({initial: true, label: 'BEHAVIOR.TYPES.defineSurface.PLACEMENTS.bottom.label'}),
		top: new fields.BooleanField({initial: true, label: 'BEHAVIOR.TYPES.defineSurface.PLACEMENTS.top.label'})
	};
};

class OcclusionRegionBehaviorType extends foundry.data.regionBehaviors.RegionBehaviorType {
	static defineSchema() {
		return placementFields();
	}
}

class ExposureRegionBehaviorType extends foundry.data.regionBehaviors.RegionBehaviorType {
	static defineSchema() {
		return placementFields();
	}
}

class CullingRegionBehaviorType extends foundry.data.regionBehaviors.RegionBehaviorType {
	static defineSchema() {
		return placementFields();
	}
}

// Hinted as core hints the Define Surface field each stands for.
function register(type, dataModel, icon, name, coreField) {
	CONFIG.RegionBehavior.dataModels[type] = dataModel;
	CONFIG.RegionBehavior.typeIcons[type] = icon;
	CONFIG.RegionBehavior.typeLabels[type] = `f2e-grid-enhancements.general.behavior.${name}.label`;
	CONFIG.RegionBehavior.typeHints[type] = `BEHAVIOR.TYPES.defineSurface.FIELDS.${coreField}.hint`;
}

export function install() {
	Hooks.once('init', () => {
		register(surfaceFeatures.OCCLUSION_BEHAVIOR_TYPE, OcclusionRegionBehaviorType, 'fa-solid fa-eye-slash', 'occlusion', 'occlusion');
		register(surfaceFeatures.EXPOSURE_BEHAVIOR_TYPE, ExposureRegionBehaviorType, 'fa-solid fa-binoculars', 'exposure', 'exposure');
		register(surfaceFeatures.CULLING_BEHAVIOR_TYPE, CullingRegionBehaviorType, 'fa-solid fa-user-slash', 'culling', 'culling');
	});
}
