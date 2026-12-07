export function sceneOf(documentOrScene) {
	let ancestor = documentOrScene;
	while (ancestor && !(ancestor instanceof Scene)) {
		ancestor = ancestor.parent;
	}
	return ancestor;
}

// A level and the levels it sees (core's level visibility).
export function levelConnectedIdentifiers(level, includeOwnId) {
	return level ? [...(includeOwnId ? [level.id] : []), ...(level.visibility?.levels ?? [])] : undefined;
}

// As core infers it (Canvas#inferLevelFromElevation): its interior before its bottom before its top.
export function inferLevelFromElevation(scene, elevation, levelIds) {
	let bestLevel = null;
	let bestRank = Infinity;
	for (const id of levelIds?.size ? levelIds : scene.levels.keys()) {
		const level = scene.levels.get(id);
		if (!level) {
			continue;
		}
		const {bottom, top} = level.elevation;
		if (elevation < bottom || elevation > top) {
			continue;
		}
		const rank = bottom < elevation && elevation < top ? 0 : bottom === elevation ? 1 : 2;
		if (rank < bestRank) {
			bestLevel = level;
			bestRank = rank;
		}
	}
	return bestLevel ?? scene.initialLevel ?? scene.firstLevel ?? null;
}
