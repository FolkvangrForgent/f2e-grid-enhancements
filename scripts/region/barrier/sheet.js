import * as barrierDocuments from '../../documents/barriers.js';
import * as roofPlan from './roof-plan.js';
import * as barrierType from './type.js';

export function install() {
	Hooks.on('renderRegionBehaviorConfig', arrangeBarrierSheet);
	Hooks.on('closeRegionBehaviorConfig', endRoofPlanPreview);
}

// In the order the window lists them: the top surface's checkbox (flat or a roof, in every mode), then the mode, whose fields
// appear below it rather than pushing it down.
const ROOF_FIELD_SHOWN = {
	show: () => true,
	shape: () => true,
	pitch: roof => roof.shape !== 'none',
	direction: roof => roof.shape === 'manual',
	ridge: roof => roof.shape === 'manual',
	ridgeCount: roof => roof.shape === 'manual',
	lowerGable: roof => roof.shape === 'auto',
	upperGable: roof => roof.shape === 'auto'
};

// Laid out like a wall's config: Placement checkboxes in one row, Restrictions with each threshold beside its restriction,
// then Advanced Options with the roof's fields and its eave and ridge heights.
function arrangeBarrierSheet(sheet, element) {
	if (!barrierDocuments.isDefineBarrier(sheet.document)) {
		return;
	}
	const groupOf = name => element.querySelector(`[name="system.${name}"]`)?.closest('.form-group');
	const placementFieldset = groupOf('bottom')?.closest('fieldset');
	if (!placementFieldset || placementFieldset.dataset.f2eGridEnhancementsArranged) {
		return;
	}
	placementFieldset.dataset.f2eGridEnhancementsArranged = 'true';
	const units = sheet.document.parent?.parent?.grid?.units || game.i18n.localize('MEASUREMENT.GridUnits');
	arrangePlacement(placementFieldset, groupOf);
	const restrictions = arrangeRestrictions(placementFieldset, groupOf);
	arrangeRoofFields(sheet, placementFieldset, restrictions, groupOf, units);
	arrangeThresholds(groupOf, units);
}

function arrangePlacement(placementFieldset, groupOf) {
	const placementTitle = game.i18n.localize('BEHAVIOR.TYPES.defineSurface.FIELDS.placement.label');
	placementFieldset.querySelector('legend').textContent = placementTitle;
	const placement = document.createElement('div');
	placement.className = 'form-group';
	placement.innerHTML = `<label>${placementTitle}</label><div class="form-fields"></div>`;
	const checkboxes = placement.querySelector('.form-fields');
	for (const name of ['top', 'sides', 'bottom']) {
		const group = groupOf(name);
		const input = group?.querySelector('input');
		if (!input) {
			continue;
		}
		const label = document.createElement('label');
		label.className = 'checkbox';
		label.append(input, game.i18n.localize(barrierType.BarrierRegionBehaviorType.schema.fields[name].label));
		checkboxes.append(label);
		group.remove();
	}
	placementFieldset.querySelector('legend').after(placement);
}

function arrangeRestrictions(placementFieldset, groupOf) {
	const restrictions = document.createElement('fieldset');
	const legend = document.createElement('legend');
	legend.textContent = game.i18n.localize('TILE.FIELDS.restrictions.label');
	restrictions.append(legend);
	for (const name of ['move', 'light', 'sight', 'sound', 'direction', 'threshold.attenuation']) {
		const group = groupOf(name);
		if (group) {
			restrictions.append(group);
		}
	}
	placementFieldset.after(restrictions);
	return restrictions;
}

// The behavior earlier on the region whose roof the region has instead of this one's, or null.
function roofTakenBy(behavior) {
	const region = behavior.parent;
	const used = region ? barrierDocuments.roofBehavior(region) : null;
	if (!used || used === behavior) {
		return null;
	}
	const behaviors = [...region.behaviors];
	return behaviors.indexOf(used) < behaviors.indexOf(behavior) ? used : null;
}

// Shows only the fields the roof's shape uses, previewing its plan as they stand. Greyed out, with a note, when an earlier
// behavior gives the region's roof.
function arrangeRoofFields(sheet, placementFieldset, restrictions, groupOf, units) {
	const behavior = sheet.document;
	const region = behavior.parent;
	const coreRoofFieldset = groupOf('roof.shape')?.closest('fieldset');
	const advanced = document.createElement('fieldset');
	advanced.innerHTML = `<legend>${game.i18n.localize('TOKEN.SECTIONS.advanced')}</legend>`;
	for (const name of Object.keys(ROOF_FIELD_SHOWN)) {
		const group = groupOf(`roof.${name}`);
		if (group) {
			advanced.append(group);
		}
	}
	restrictions.after(advanced);
	if (coreRoofFieldset && coreRoofFieldset !== placementFieldset && !coreRoofFieldset.querySelector('.form-group')) {
		coreRoofFieldset.remove();
	}
	const roofFieldValue = name => advanced.querySelector(`[name="system.roof.${name}"]`)?.value;
	const roofAsShown = () =>
		Object.fromEntries(
			Object.entries(barrierDocuments.ROOF_FIELD_DEFAULTS).map(([name, defaultValue]) => {
				const text = roofFieldValue(name) ?? '';
				return [name, text === '' ? defaultValue : typeof defaultValue === 'number' ? Number(text) : text];
			})
		);
	const showUsedRoofFields = () => {
		const roof = roofAsShown();
		for (const [name, isShown] of Object.entries(ROOF_FIELD_SHOWN)) {
			const group = groupOf(`roof.${name}`);
			if (group) {
				group.hidden = !isShown(roof);
			}
		}
	};
	const heightRangeHint = document.createElement('p');
	heightRangeHint.className = 'hint';
	advanced.append(heightRangeHint);
	const roofOwner = roofTakenBy(behavior);
	if (roofOwner) {
		for (const name of Object.keys(ROOF_FIELD_SHOWN)) {
			const group = name === 'show' ? null : groupOf(`roof.${name}`);
			if (!group) {
				continue;
			}
			group.style.opacity = '0.5';
			for (const input of group.querySelectorAll('input, select')) {
				input.disabled = true;
			}
		}
		heightRangeHint.textContent = game.i18n.format('f2e-grid-enhancements.general.behavior.barrier.roofTaken', {behavior: roofOwner.name});
	}
	const showHeightRange = () => {
		if (roofOwner) {
			return;
		}
		const roof = roofAsShown();
		sheetsPreviewingRoof.add(sheet);
		roofPlan.previewRoofPlan(region, roof.shape === 'none' ? null : roof);
		const roofedTop = region ? barrierDocuments.regionRoofFaces(region, roof) : null;
		heightRangeHint.hidden = !roofedTop;
		if (!roofedTop) {
			return;
		}
		const formatHeight = elevation => `${Math.round(elevation * 10) / 10} ${units}`;
		const eaves = Math.min(...roofedTop.pieces.map(piece => piece.low));
		const ridge = Math.max(...roofedTop.pieces.map(piece => piece.high));
		heightRangeHint.textContent = game.i18n.format('f2e-grid-enhancements.general.behavior.barrier.roofRange', {eaves: formatHeight(eaves), ridge: formatHeight(ridge)});
	};
	// a roof's gable ends take the top's placement (barrierDocuments.blocksAtSides), so Sides does nothing under one
	const sidesInput = placementFieldset.querySelector('[name="system.sides"]');
	const sidesLabel = sidesInput?.closest('label');
	const greySidesUnderRoof = () => {
		if (!sidesInput) {
			return;
		}
		const roof = roofAsShown();
		const isRoofed = !!roofOwner || (roof.shape !== 'none' && roof.pitch > 0);
		sidesInput.disabled = isRoofed;
		sidesLabel.style.opacity = isRoofed ? '0.5' : '';
		sidesLabel.title = isRoofed ? game.i18n.localize('f2e-grid-enhancements.general.behavior.barrier.sidesUnderRoof') : '';
	};
	const showRoofFieldsAndHeights = () => {
		showUsedRoofFields();
		showHeightRange();
		greySidesUnderRoof();
	};
	advanced.addEventListener('change', showRoofFieldsAndHeights);
	advanced.addEventListener('input', showHeightRange);
	showRoofFieldsAndHeights();
}

// As on walls: thresholds only for Proximity and Reverse Proximity (disabled otherwise, so not submitted), attenuation only
// while one is shown.
function arrangeThresholds(groupOf, units) {
	const thresholds = [];
	for (const type of ['light', 'sight', 'sound']) {
		const select = groupOf(type)?.querySelector('select');
		const thresholdGroup = groupOf(`threshold.${type}`);
		const input = thresholdGroup?.querySelector('input');
		if (!select || !input) {
			continue;
		}
		input.classList.add('threshold');
		input.placeholder = units;
		select.after(input);
		thresholdGroup.remove();
		thresholds.push({select, input});
	}
	const attenuationGroup = groupOf('threshold.attenuation');
	const showUsedThresholds = () => {
		let anyThreshold = false;
		for (const {select, input} of thresholds) {
			const isThreshold = Number(select.value) >= CONST.EDGE_SENSE_TYPES.PROXIMITY;
			anyThreshold ||= isThreshold;
			input.hidden = !isThreshold;
			input.disabled = !isThreshold;
		}
		if (attenuationGroup) {
			attenuationGroup.hidden = !anyThreshold;
		}
	};
	for (const {select} of thresholds) {
		select.addEventListener('change', showUsedThresholds);
	}
	showUsedThresholds();
}

// The behavior windows previewing a roof plan.
const sheetsPreviewingRoof = new WeakSet();

// The roof plan previewed while the window is open goes back to the roof as saved when it closes.
function endRoofPlanPreview(sheet) {
	if (!barrierDocuments.isDefineBarrier(sheet.document) || !sheetsPreviewingRoof.has(sheet)) {
		return;
	}
	sheetsPreviewingRoof.delete(sheet);
	roofPlan.previewRoofPlan(sheet.document.parent, undefined);
}
