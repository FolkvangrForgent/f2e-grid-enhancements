import * as loaders from './crate/loader.js';
import * as distance from './distance/index.js';
import * as patches from './foundry/patch.js';
import * as settings from './foundry/setting.js';
import * as perception from './perception/index.js';
import * as raycast from './raycast/index.js';
import * as region from './region/index.js';
import * as scene from './scene/index.js';
import * as sync from './sync/index.js';
import * as token from './token/index.js';
import * as wall from './wall/index.js';

patches.install();
settings.install();
sync.install();
perception.install();
wall.install();
scene.install();
region.install();
token.install();

Hooks.once('init', () => {
	game.modules.get('f2e-grid-enhancements').api = Object.freeze({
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
