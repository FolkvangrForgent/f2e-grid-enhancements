import * as constants from '../constants.js';

const cachedValuesByKey = new Map();

export function get(key) {
	if (!cachedValuesByKey.has(key)) {
		cachedValuesByKey.set(key, game.settings.get(constants.MODULE_ID, key));
	}
	return cachedValuesByKey.get(key);
}

const changeListenersByKey = new Map();

export function listen(key, listener) {
	if (!changeListenersByKey.has(key)) {
		changeListenersByKey.set(key, []);
	}
	changeListenersByKey.get(key).push(listener);
}

export function register(key, type, options = {}) {
	if ('onChange' in options) {
		throw new Error(`setting ${key}: react to changes with setting.listen, not an onChange option`);
	}
	const {placeholder, ...config} = options;
	if (placeholder) {
		Object.defineProperty(type, 'placeholder', {get: placeholder, configurable: true});
	}
	game.settings.register(constants.MODULE_ID, key, {
		name: `f2e-grid-enhancements.setting.${key}.name`,
		hint: `f2e-grid-enhancements.setting.${key}.hint`,
		scope: 'world',
		config: true,
		type,
		...config,
		onChange: (...args) => {
			cachedValuesByKey.delete(key);
			for (const listener of changeListenersByKey.get(key) ?? []) {
				listener(...args);
			}
		}
	});
}

const SETTING_SECTIONS = ['general.', 'system.f2e.'];
const SETTING_GROUPS = ['general.visualization.', 'general.detection.', 'general.scene.', 'general.hex.', 'general.square.', 'general.gridless.'];

const settingTitle = keyPrefix => game.i18n.localize(`f2e-grid-enhancements.setting.${keyPrefix}title`);

function settingFormGroups(element, keyPrefix) {
	const inputs = element.querySelectorAll(`[name^="f2e-grid-enhancements.${keyPrefix}"]`);
	return [...new Set(Array.from(inputs, input => input.closest('.form-group')).filter(Boolean))];
}

function settingGroups(element, keyPrefix) {
	const formGroups = settingFormGroups(element, keyPrefix);
	if (!formGroups.length || element.querySelector(`fieldset.f2e-grid-enhancements-group[data-key-prefix="${keyPrefix}"]`)) {
		return;
	}
	const fieldset = document.createElement('fieldset');
	fieldset.className = 'f2e-grid-enhancements-group';
	fieldset.dataset.keyPrefix = keyPrefix;
	const legend = document.createElement('legend');
	legend.textContent = settingTitle(keyPrefix);
	formGroups[0].before(fieldset);
	fieldset.append(legend, ...formGroups);
}

function settingSections(element, keyPrefix) {
	const [firstFormGroup] = settingFormGroups(element, keyPrefix);
	if (!firstFormGroup || element.querySelector(`.f2e-grid-enhancements-heading[data-key-prefix="${keyPrefix}"]`)) {
		return;
	}
	const heading = document.createElement('h4');
	heading.className = 'divider f2e-grid-enhancements-heading';
	heading.dataset.keyPrefix = keyPrefix;
	heading.textContent = settingTitle(keyPrefix);
	(firstFormGroup.closest('fieldset.f2e-grid-enhancements-group') ?? firstFormGroup).before(heading);
}

// The settings window lists this module's settings under headings by section and in boxes by group, both read from the key.
export function install() {
	Hooks.on('renderSettingsConfig', (settingsConfig, element) => {
		for (const settingGroup of SETTING_GROUPS) {
			settingGroups(element, settingGroup);
		}
		for (const section of SETTING_SECTIONS) {
			settingSections(element, section);
		}
	});
}
