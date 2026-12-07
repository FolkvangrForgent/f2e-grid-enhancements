import * as constants from '../constants.js';

const OVERRIDE_FLAGS = {
	top: {enabled: 'top-enabled', elevation: 'top-elevation', unbounded: Infinity},
	bottom: {enabled: 'bottom-enabled', elevation: 'bottom-elevation', unbounded: -Infinity}
};

export function wallElevationOverride(wall, end) {
	const flags = wall.flags?.[constants.MODULE_ID];
	const flagKeys = OVERRIDE_FLAGS[end];
	return elevationOverride(end, !!flags?.[flagKeys.enabled], flags?.[flagKeys.elevation]);
}

// An end's override from its checkbox and stored value: none unless enabled; an enabled one with no value is unbounded; one
// that is not a number counts as no override.
export function elevationOverride(end, isEnabled, value) {
	if (!isEnabled) {
		return null;
	}
	const storedValue = value ?? OVERRIDE_FLAGS[end].unbounded;
	const trimmedValue = typeof storedValue === 'string' ? storedValue.trim() : storedValue;
	const elevation = (trimmedValue ?? '') === '' ? NaN : Number(trimmedValue);
	return Number.isNaN(elevation) ? null : elevation;
}

export function wallElevationRange(ownBottom, ownTop, level) {
	return {bottom: ownBottom ?? level?.elevation?.bottom ?? -Infinity, top: ownTop ?? level?.elevation?.top ?? Infinity};
}
