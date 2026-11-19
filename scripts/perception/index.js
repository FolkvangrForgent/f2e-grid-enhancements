import {wasmReady} from '../crate/loader.js';
import * as collision from './collision.js';
import * as exposure from './exposure.js';
import * as footprint from './footprint.js';
import * as light from './light.js';
import * as sound from './sound.js';
import * as surfaceReveal from './surface-reveal.js';
import * as vision from './vision.js';
import * as visualizer from './visualizer/index.js';

export function install() {
	collision.install();
	exposure.install();
	footprint.install();
	light.install();
	sound.install();
	vision.install();
	visualizer.install();
	surfaceReveal.install();
	wasmReady.then(initializeSourcesAgainOnceLoaded);
}

// Sources made before the raycast loaded used core's checks; made again, they use it.
function initializeSourcesAgainOnceLoaded(loaded) {
	// the module can load before Foundry has made its canvas global
	if (loaded && globalThis.canvas?.ready) canvas.perception.update({initializeVision: true, initializeLighting: true, initializeSounds: true});
}
