// Core's surface exposure (ElevatedSurfaceExposureGenerator, kept for fog of war exploration) worked out by the crate
// instead of Clipper.

import * as exposureCodec from '../crate/exposure-codec.js';
import * as patches from '../foundry/patch.js';

export function install() {
	Hooks.once('init', () => {
		patches.add('foundry.canvas.geometry.ElevatedSurfaceExposureGenerator.compute', (wrapped, generatorClass, polygon, options) => exposureCodec.surfaceExposure(polygon, options));
	});
}
