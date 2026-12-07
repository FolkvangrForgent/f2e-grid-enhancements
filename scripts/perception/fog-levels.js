// A token's movement to another level changes its level only once its animation is over, and until then it sees from its
// elevation on the way. Core saves what it sees to the viewed level's fog of war, so a token climbing out of the level would
// explore that level from above. Instead what a token sees past the height of the level it is leaving is saved to the fog of
// the level it is at: visibility is drawn for that level apart (visibility-group.js), and the fog manager saves it
// (fog-manager.js).
//
// Only the token's own movement is asked, whatever gave it the level. One that stays on its level at another's elevation
// explores the level it is on, as in core: its user goes on viewing that level.

const bottomOf = level => level.elevation.bottom ?? -Infinity;
const topOf = level => level.elevation.top ?? Infinity;
const isWithin = (level, elevation) => elevation >= bottomOf(level) && elevation <= topOf(level);

const STATES_WITH_MORE_TO_GO = new Set(['pending', 'paused']);

// The level the token's movement ends on, past any pause on its way.
function destinationLevelId({movement, _source}) {
	// a planned one has pending waypoints too, but has not started
	const last = STATES_WITH_MORE_TO_GO.has(movement?.state) ? movement.pending.waypoints.at(-1) : null;
	return last?.level ?? _source.level;
}

/**
 * The level the token is, as drawn, at the elevation of while it moves to another level than the one it is still on; else null.
 * @param {Token} token
 * @returns {string|null}
 */
export function levelBeingEntered(token) {
	const {parent: scene, elevation, level: leavingId} = token.document;
	const enteringId = destinationLevelId(token.document);
	// without Vision Animation it sees from where it started until it is there
	if (enteringId === leavingId || !game.settings.get('core', 'visionAnimation')) {
		return null;
	}
	const leaving = scene?.levels.get(leavingId);
	const entering = scene?.levels.get(enteringId);
	if (!leaving || !entering) {
		return null;
	}
	if (isWithin(entering, elevation)) {
		// where the level above starts, it stands on that level's floor
		return isWithin(leaving, elevation) && elevation !== topOf(leaving) ? null : enteringId;
	}
	if (isWithin(leaving, elevation)) {
		return null;
	}
	// on its way past the levels between
	const passing = scene.levels.filter(level => elevation >= bottomOf(level) && elevation < topOf(level));
	return passing.length === 1 ? passing[0].id : enteringId;
}

/**
 * The tokens exploring the viewed level.
 * @returns {Token[]}
 */
export function exploringTokens() {
	const {fog} = canvas;
	if (!fog.tokenVision || !fog.fogExploration) {
		return [];
	}
	// shared exploration draws its own sources, of every player's token
	return (canvas.tokens?.placeables ?? []).filter(token => token.vision?.active || (fog.sharedExploration && token._isFogExplorationSource()));
}
