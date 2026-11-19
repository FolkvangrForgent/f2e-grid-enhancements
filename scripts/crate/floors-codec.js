// Written as wasm/src/ffi/floors.rs reads it.

import {levelConnectedIdentifiers} from '../documents/levels.js';
import {readOutput, writeInput, writeInputParts} from './buffers.js';
import {callWasm} from './loader.js';

// What needs Foundry's documents is worked out here: the levels the source sees, its base floor (the lowest bottom of those at
// or below it), and which levels are drawn.
export function gatherLightingInput(index, {scene, origin, type, level, radius = Infinity, externalRadius = 0, useThreshold = true, priority = 0, sphereRadius = radius}, box) {
	const sourceElevation = origin.elevation ?? 0;
	// the source's level and the levels it sees, as for the raycast's rays; documents on no level always count
	const levelIds = levelConnectedIdentifiers(level, true);
	const activeLevelIndexes = levelIds ? levelIds.map(id => index.levelIndexById.get(id)).filter(levelIndex => levelIndex !== undefined) : null;
	const bottoms = [level?.elevation?.bottom, ...(activeLevelIndexes ?? []).map(levelIndex => index.levels[levelIndex].bottom)].filter(bottom => Number.isFinite(bottom) && bottom <= sourceElevation);
	const baseElevation = bottoms.length ? Math.min(...bottoms) : sourceElevation;
	// core draws the maps of the source's level and the levels it lists
	const drawnLevelIds = new Set(level ? [level.id, ...(level.visibility?.levels ?? [])] : []);
	const encoded = [index.slot, origin.x, origin.y, sourceElevation, CONST.EDGE_RESTRICTION_TYPES.indexOf(type), radius, externalRadius, useThreshold ? 1 : 0, box.minX, box.minY, box.maxX, box.maxY];
	encoded.push(CONFIG.Wall.thresholdAttenuationMultiplier ?? 1, baseElevation, level?.elevation?.top ?? Infinity);
	if (activeLevelIndexes) encoded.push(activeLevelIndexes.length, ...activeLevelIndexes);
	else encoded.push(-1);
	encoded.push(scene.levels.size);
	for (const sceneLevel of scene.levels) encoded.push(sceneLevel.elevation.bottom ?? -Infinity, sceneLevel.elevation.top ?? Infinity, drawnLevelIds.has(sceneLevel.id) ? 1 : 0);
	// a light or darkness casts onto surfaces within its sphere (the volume it has in 3D); vision and sound reach in plan
	const sphereReach = (type === 'light' || type === 'darkness') && sphereRadius > 0 ? sphereRadius : Infinity;
	encoded.push(priority, sphereReach);
	return callWasm(exports => {
		writeInput(exports, encoded);
		return readOutput(exports, exports.gather_floors()).slice();
	});
}

// A failure turns the module off for good (callWasm). The result is copied out of the crate's memory, which the next call
// overwrites.
export const litFloors = encodedInput =>
	callWasm(exports => {
		writeInput(exports, encodedInput);
		return readOutput(exports, exports.lit_floors()).slice();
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

export function piecesCutToLitFloors(points, encodedLit) {
	return callWasm(exports => {
		writeInputParts(exports, [1, points.length / 2, points, encodedLit]);
		return decodePieces(readOutput(exports, exports.cut_to_lit()));
	});
}
