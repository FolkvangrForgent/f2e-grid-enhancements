import {wasmReady} from './crate/loader.js';
import * as sceneStore from './crate/scene-store.js';
import * as distance from './distance/index.js';
import * as documentChanges from './documents/document-changes.js';
import * as sourceVolumes from './documents/source-volumes.js';
import * as patch from './foundry/patch.js';
import * as perception from './perception/index.js';
import * as raycast from './raycast/index.js';
import * as region from './region/index.js';
import * as scene from './scene/index.js';
import * as token from './token/index.js';
import * as wall from './wall/index.js';

patch.install();
documentChanges.install();
sceneStore.install();
sourceVolumes.install();
perception.install();
wall.install();
scene.install();
region.install();
token.install();

Hooks.once('init', () => {
	game.modules.get('f2e-grid-enhancements').api = Object.freeze({
		raycastReady: wasmReady,
		raycastBarriers: raycast.raycastBarriers,
		raycastRegions: raycast.raycastRegions,
		raycastTokens: raycast.raycastTokens,
		raycastSources: raycast.raycastSources,
		raycastBarriersBatch: raycast.raycastBarriersBatch,
		raycastRegionsBatch: raycast.raycastRegionsBatch,
		raycastTokensBatch: raycast.raycastTokensBatch,
		raycastSourcesBatch: raycast.raycastSourcesBatch,
		distance: distance.distance
	});
	if (['pf2e', 'sf2e'].includes(game.system.id)) {
		import('./system/f2e/index.js').then(f2e => f2e.install());
	}
});

const SETTING_SECTIONS = ['general.', 'system.f2e.'];
const SETTING_GROUPS = ['general.visualization.', 'general.scene.', 'general.hex.', 'general.square.', 'general.gridless.'];

const settingTitle = keyPrefix => game.i18n.localize(`f2e-grid-enhancements.setting.${keyPrefix}title`);

function settingFormGroups(element, keyPrefix) {
	const inputs = element.querySelectorAll(`[name^="f2e-grid-enhancements.${keyPrefix}"]`);
	return [...new Set(Array.from(inputs, input => input.closest('.form-group')).filter(Boolean))];
}

function settingGroups(element, keyPrefix) {
	const formGroups = settingFormGroups(element, keyPrefix);
	if (!formGroups.length || element.querySelector(`fieldset.f2e-grid-enhancements-group[data-key-prefix="${keyPrefix}"]`)) return;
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
	if (!firstFormGroup || element.querySelector(`.f2e-grid-enhancements-heading[data-key-prefix="${keyPrefix}"]`)) return;
	const heading = document.createElement('h4');
	heading.className = 'divider f2e-grid-enhancements-heading';
	heading.dataset.keyPrefix = keyPrefix;
	heading.textContent = settingTitle(keyPrefix);
	(firstFormGroup.closest('fieldset.f2e-grid-enhancements-group') ?? firstFormGroup).before(heading);
}

Hooks.on('renderSettingsConfig', (settingsConfig, element) => {
	for (const settingGroup of SETTING_GROUPS) settingGroups(element, settingGroup);
	for (const section of SETTING_SECTIONS) settingSections(element, section);
});
