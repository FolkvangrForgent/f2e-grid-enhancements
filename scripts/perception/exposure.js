// Core's surface exposure (ElevatedSurfaceExposureGenerator, kept for fog of war exploration) worked out by the crate
// instead of Clipper; core works it out while the crate is not loaded.

import * as exposureCodec from '../crate/exposure-codec.js';
import * as loaders from '../crate/loader.js';
import * as patches from '../foundry/patch.js';

export function install() {
	Hooks.once('init', () => {
		patches.addWhile(loaders.isWasmReady, 'foundry.canvas.geometry.ElevatedSurfaceExposureGenerator.compute', (wrapped, generatorClass, polygon, options) =>
			exposureCodec.surfaceExposure(polygon, options)
		);
	});
}
