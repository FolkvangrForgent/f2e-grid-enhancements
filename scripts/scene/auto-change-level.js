// A scene option: when a movement of a token on such a scene ends at an elevation on another of its levels, the token is moved
// to that level, as a Change Level region moves it. Only while the scene's levels stack one on the next (documents/levels.js
// sequentialLevels), so every elevation has one level.
import * as levelDocuments from '../documents/levels.js';
import * as helpers from './helpers.js';

export function install() {
	Hooks.on('renderSceneConfig', addAutoChangeLevelOption);
	Hooks.on('moveToken', changeLevelByElevation);
}

// Greyed out, label and hint too, while the levels do not stack (its hint says what it needs); left as saved, since a disabled
// input is not submitted.
function addAutoChangeLevelOption(sheet, element) {
	const group = helpers.addLevelsTabCheckbox(sheet, element, 'auto-change-level');
	const checkbox = group?.querySelector('input');
	if (!checkbox || levelDocuments.sequentialLevels(sheet.document)) {
		return;
	}
	checkbox.disabled = true;
	group.style.opacity = '0.5';
}

// By the user who moved the token, once its movement is over and its animation done.
// The hook's movement has no state since 14.371; it is stopped when constrained and completed with nothing pending, as core
// decides it.
const isMovementFinished = movement => movement.constrained || movement.pending.waypoints.length === 0;

async function changeLevelByElevation(token, movement, operation, user) {
	if (!user.isSelf || !isMovementFinished(movement)) {
		return;
	}
	const scene = token.parent;
	if (!scene?.getFlag('f2e-grid-enhancements', 'auto-change-level')) {
		return;
	}
	const levels = levelDocuments.sequentialLevels(scene);
	if (!levels) {
		return;
	}
	if (token.rendered && token.object.movementAnimationPromise) {
		await game.raceWithWindowHidden(token.object.movementAnimationPromise);
	}
	// unless it moved on meanwhile
	if (token.movement.id !== movement.id) {
		return;
	}
	const level = levelDocuments.stackedLevelAtElevation(levels, token._source.elevation);
	const originLevelId = token._source.level;
	if (!level || level.id === originLevelId) {
		return;
	}
	// a displacement: no movement cost, and no Change Level region asks again
	await token.move({level: level.id, action: 'displace'});
	// the GM's view follows the token, as for a Change Level region
	if (game.user.isGM && scene.isView && canvas.level?.id === originLevelId) {
		await scene.view({level: level.id, controlledTokens: [token.id]});
	}
}
