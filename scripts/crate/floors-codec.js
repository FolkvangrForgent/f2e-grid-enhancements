// Written as wasm/src/ffi/floors.rs reads it.

import * as levelDocuments from '../documents/levels.js';
import * as buffers from './buffers.js';
import * as loaders from './loader.js';

// What needs Foundry's documents is worked out here: the levels the source sees, its base floor (the lowest bottom of those at
// or below it), and which levels are drawn.
export function gatherLightingInput(index, {scene, origin, type, level, radius = Infinity, externalRadius = 0, useThreshold = true, priority = 0, sphereRadius = radius}, box) {
	const sourceElevation = origin.elevation ?? 0;
	// the source's level and the levels it sees, as for the raycast's rays; documents on no level always count
	const levelIds = levelDocuments.levelConnectedIdentifiers(level, true);
	const activeLevelIndexes = levelIds ? levelIds.map(id => index.levelIndexById.get(id)).filter(levelIndex => levelIndex !== undefined) : null;
	const bottoms = [level?.elevation?.bottom, ...(activeLevelIndexes ?? []).map(levelIndex => index.levels[levelIndex].bottom)].filter(bottom => Number.isFinite(bottom) && bottom <= sourceElevation);
	const baseElevation = bottoms.length ? Math.min(...bottoms) : sourceElevation;
	// core draws the maps of the source's level and the levels it lists below it (never those above: from a level, the floors
	// above are not seen)
	const levelBottom = level?.elevation?.bottom ?? -Infinity;
	const isListedBelow = id => (scene.levels.get(id)?.elevation.bottom ?? Infinity) < levelBottom;
	const drawnLevelIds = new Set(level ? [level.id, ...[...(level.visibility?.levels ?? [])].filter(isListedBelow)] : []);
	const encoded = [index.slot, origin.x, origin.y, sourceElevation, CONST.EDGE_RESTRICTION_TYPES.indexOf(type), radius, externalRadius, useThreshold ? 1 : 0, box.minX, box.minY, box.maxX, box.maxY];
	encoded.push(CONFIG.Wall.thresholdAttenuationMultiplier ?? 1, baseElevation, levelBottom, level?.elevation?.top ?? Infinity);
	if (activeLevelIndexes) {
		encoded.push(activeLevelIndexes.length, ...activeLevelIndexes);
	} else {
		encoded.push(-1);
	}
	encoded.push(scene.levels.size);
	for (const sceneLevel of scene.levels) {
		encoded.push(sceneLevel.elevation.bottom ?? -Infinity, sceneLevel.elevation.top ?? Infinity, drawnLevelIds.has(sceneLevel.id) ? 1 : 0);
	}
	// a light or darkness casts onto surfaces within its sphere (the volume it has in 3D); vision and sound reach in plan
	const sphereReach = (type === 'light' || type === 'darkness') && sphereRadius > 0 ? sphereRadius : Infinity;
	encoded.push(priority, sphereReach);
	return loaders.callWasm(exports => {
		buffers.writeInput(exports, encoded);
		return buffers.readOutput(exports, exports.gather_floors()).slice();
	});
}

// A failure turns the module off for good (callWasm). The result is copied out of the crate's memory, which the next call
// overwrites.
export const litFloors = encodedInput =>
	loaders.callWasm(exports => {
		buffers.writeInput(exports, encodedInput);
		return buffers.readOutput(exports, exports.lit_floors()).slice();
	});

function decodePieces(output) {
	const pieces = [];
	let readOffset = 0;
	const readPath = () => {
		const pointCount = output[readOffset++];
		const points = Array.from(output.subarray(readOffset, readOffset + pointCount * 2));
		readOffset += pointCount * 2;
		return new PIXI.Polygon(points);
	};
	const pieceCount = output[readOffset++];
	for (let piece = 0; piece < pieceCount; piece++) {
		const pathCount = output[readOffset++];
		const outline = readPath();
		outline.holes = Array.from({length: pathCount - 1}, readPath);
		pieces.push(outline);
	}
	return pieces;
}

// What follows the lit paths in the lit floors' output: each floor's lit part with its drop below the source (as the mesher
// reads it, crate/mesh-codec.js).
export function floorDropsOf(encodedLit) {
	let offset = 1;
	for (let path = 0; path < encodedLit[0]; path++) {
		offset += 1 + 2 * encodedLit[offset];
	}
	return offset < encodedLit.length ? encodedLit.subarray(offset) : null;
}

export function piecesCutToLitFloors(points, encodedLit) {
	return loaders.callWasm(exports => {
		buffers.writeInputParts(exports, [1, points.length / 2, points, encodedLit]);
		return decodePieces(buffers.readOutput(exports, exports.cut_to_lit()));
	});
}
