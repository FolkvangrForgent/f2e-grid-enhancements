import * as loaders from '../crate/loader.js';
import * as patches from '../foundry/patch.js';
import * as exposure from './exposure.js';
import * as floors from './floors/index.js';
import * as footprint from './footprint.js';
import * as sourceReplicas from './source-replicas.js';
import * as mode from './mode.js';
import * as raycastPolygons from './raycast-polygon.js';
import * as sound from './sound.js';
import * as sourceClasses from './sources.js';
import * as surfaceMemory from './surface-memory.js';
import * as surfaceReveal from './surface-reveal.js';
import * as vision from './vision.js';
import * as visionRange from './vision-range.js';
import * as visualizer from './visualizer/index.js';

export function install() {
	Hooks.once('init', mode.register);
	raycastPolygons.install();
	sourceClasses.install();
	exposure.install();
	floors.install();
	footprint.install();
	sourceReplicas.install();
	sound.install();
	vision.install();
	visionRange.install();
	visualizer.install();
	surfaceReveal.install();
	surfaceMemory.install();
	// so the canvas, and every source, polygon and test on it, is made only once the crate has loaded or failed
	patches.add('foundry.Game.prototype.initializeCanvas', async (wrapped, _game, ...args) => {
		await loaders.wasmReady;
		return wrapped(...args);
	});
}
