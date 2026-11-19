// Core's surface exposure (ElevatedSurfaceExposureGenerator, kept for fog of war exploration) worked out by the crate
// instead of Clipper; core works it out while the crate is not loaded.

import {surfaceExposure} from '../crate/exposure-codec.js';
import {isWasmReady} from '../crate/loader.js';
import * as patch from '../foundry/patch.js';

export function install() {
	Hooks.once('init', () => {
		patch.add('foundry.canvas.geometry.ElevatedSurfaceExposureGenerator.compute', (wrapped, generatorClass, polygon, options) => {
			if (!isWasmReady()) return wrapped(polygon, options);
			return surfaceExposure(polygon, options);
		});
	});
}
