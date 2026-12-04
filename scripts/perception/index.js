import * as loaders from '../crate/loader.js';
import * as exposure from './exposure.js';
import * as footprint from './footprint.js';
import * as sourceReplicas from './source-replicas.js';
import * as mode from './mode.js';
import * as raycastPolygons from './raycast-polygon.js';
import * as sound from './sound.js';
import * as sourceClasses from './sources.js';
import * as surfaceReveal from './surface-reveal.js';
import * as vision from './vision.js';
import * as visualizer from './visualizer/index.js';

export function install() {
	Hooks.once('init', mode.register);
	raycastPolygons.install();
	sourceClasses.install();
	exposure.install();
	footprint.install();
	sourceReplicas.install();
	sound.install();
	vision.install();
	visualizer.install();
	surfaceReveal.install();
	loaders.wasmReady.then(initializeSourcesAgainOnceLoaded);
}

// Sources made before the raycast loaded used core's checks; made again, they use it.
function initializeSourcesAgainOnceLoaded(loaded) {
	// the module can load before Foundry has made its canvas global
	if (loaded) {
		mode.reinitializeSources();
	}
}
