// Read by wasm/src/ffi/scene.rs upload_sources.

import * as sourceVolumes from '../documents/source-volumes.js';
import * as buffers from './buffers.js';
import * as loaders from './loader.js';

// Uploaded whenever the list of volumes changes.
const uploadedVolumesByScene = new WeakMap();
const REACH_CODES = {unbounded: 0, sphere: 1, cylinder: 2};

export function uploadSourceVolumes(scene, index) {
	const volumes = sourceVolumes.sourceVolumes(scene);
	const uploaded = uploadedVolumesByScene.get(scene);
	const isUploaded = uploaded?.slot === index.slot && uploaded.volumes.length === volumes.length && uploaded.volumes.every((volume, position) => volume === volumes[position]);
	if (isUploaded) {
		return volumes;
	}
	const encoder = new buffers.Encoder();
	encoder.push(volumes.length);
	for (const volume of volumes) {
		encoder.push(volume.types, CONST.EDGE_RESTRICTION_TYPES.indexOf(volume.ownType), volume.priority, REACH_CODES[volume.reach], volume.walls ? 1 : 0);
		encoder.push(volume.centerX, volume.centerY, volume.centerZ, volume.radiusXY, volume.radiusZ, volume.minX, volume.minY, volume.maxX, volume.maxY);
		encoder.list(volume.edges);
		encoder.push(volume.occluders.length);
		for (const occluder of volume.occluders) {
			encoder.push(occluder.minX, occluder.minY, occluder.maxX, occluder.maxY);
			encoder.list(occluder.edges);
		}
		const columns = volume.columns ?? [];
		encoder.push(columns.length);
		for (const column of columns) {
			encoder.push(column.halfHeight);
			encoder.list(column.points);
		}
	}
	loaders.callWasm(exports => {
		buffers.writeInput(exports, encoder.encoded());
		loaders.assertUploadRead(exports.scene_upload_sources(index.slot), 'source volume');
	});
	// what is worked out from the volumes (the floor lighting's occluders) knows they changed
	index.sourcesGeneration = (index.sourcesGeneration ?? 0) + 1;
	uploadedVolumesByScene.set(scene, {slot: index.slot, volumes});
	return volumes;
}
