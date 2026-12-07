import * as constants from './constants.js';
import * as loaders from './crate/loader.js';
import * as distance from './distance.js';
import * as patches from './foundry/patch.js';
import * as settings from './foundry/setting.js';
import * as perception from './perception/index.js';
import * as raycast from './raycast.js';
import * as region from './region/index.js';
import * as scene from './scene.js';
import * as sync from './sync.js';
import * as token from './token.js';
import * as wall from './wall.js';

patches.install();
// a crate that cannot load leaves the module off for the session
loaders.wasmReady.then(isLoaded => isLoaded || patches.turnOff());
settings.install();
sync.install();
perception.install();
wall.install();
scene.install();
region.install();
token.install();

Hooks.once('init', () => {
	game.modules.get(constants.MODULE_ID).api = Object.freeze({
		raycastReady: loaders.wasmReady,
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

// API.md: once Foundry is ready and the WebAssembly has loaded or failed
Hooks.once('ready', () =>
	loaders.wasmReady.then(isRaycastLoaded => {
		if (!isRaycastLoaded) {
			ui.notifications.error('f2e-grid-enhancements.general.crate.failed', {localize: true, permanent: true});
		}
		Hooks.callAll('f2eGridEnhancements.ready', game.modules.get(constants.MODULE_ID).api, isRaycastLoaded);
	})
);
