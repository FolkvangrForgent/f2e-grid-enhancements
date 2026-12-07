import * as distance from '../../distance.js';
import * as grids from '../../documents/grid.js';
import * as tokenDocuments from '../../documents/token.js';
import * as walls from '../../documents/wall.js';
import * as settings from '../../foundry/setting.js';
import * as raycast from '../../raycast.js';

const ALTERNATING_DIAGONALS = [CONST.GRID_DIAGONALS.ALTERNATING_1, CONST.GRID_DIAGONALS.ALTERNATING_2];

// The 10-foot reach exception: on 5-foot alternating-diagonal grids, one space off a path with more than one diagonal.
function reachExceptionDiscount(grid, path) {
	if (grid.distance === 5 && path.diagonals > 1 && ALTERNATING_DIAGONALS.includes(grid.diagonals) && grids.gridIsFeet(grid)) {
		return path.distance - grid.distance;
	}
	return path.distance;
}

export function measureTokenDistance(wrapped, token, target, options) {
	const discount = options?.reach === 10 && settings.get('system.f2e.reach-exception') ? reachExceptionDiscount : undefined;
	const targetVolumeOrPoint = target instanceof foundry.canvas.placeables.Token ? target.document : {...tokenDocuments.tokenCenterMiddle(token), ...target};
	return Math.max(0, Math.round(distance.distance(token.scene.grid, tokenDocuments.asTokenDocument(token), targetVolumeOrPoint, discount) * 10) / 10);
}

// The tokens the user could reach with: controlled ones and their character's, of creatures or parties they own.
function reachingTokens(layer) {
	const candidates = [...new Set([layer.controlled, game.user.character?.getActiveTokens(true, false) ?? []].flat())];
	return candidates.filter(token => token.actor?.isOwner && token.actor.isOfType('creature', 'party'));
}

// Whether a ray from the token's centre reaches any of the points without a wall or barrier restricting movement between.
function isAnyPointUnblocked(token, points) {
	const scene = token.document.parent;
	const origin = tokenDocuments.tokenCenterMiddle(token);
	const level = scene.levels.get(token.document.level);
	return raycast.isAnyUnblocked(
		scene,
		points.map(point => [origin, point]),
		{edgeRestrictionType: 'move', level}
	);
}

// How far a door's reach points sit off its line, toward the reaching token: measured in the space on the token's side, and a
// ray to one does not cross the door.
const DOOR_POINT_OFFSET = 2;

// The heights a door spans where the token is: its own, else its level's (the token's when the door is on it).
function doorElevationRange(wall, token) {
	const scene = wall.parent;
	const tokenLevel = token.document.level;
	const levelId = !wall.levels?.size || wall.levels.has(tokenLevel) ? tokenLevel : wall.levels.first();
	return walls.wallElevationRange(walls.wallElevationOverride(wall, 'bottom'), walls.wallElevationOverride(wall, 'top'), scene.levels.get(levelId));
}

// Points along the door every half space and at its ends, at the height within it nearest the token's middle.
function doorReachPoints(wall, token) {
	const [x0, y0, x1, y1] = wall.c;
	const origin = tokenDocuments.tokenCenterMiddle(token);
	const {bottom, top} = doorElevationRange(wall, token);
	const elevation = Math.min(Math.max(origin.elevation, bottom), top);
	const length = Math.hypot(x1 - x0, y1 - y0);
	if (!(length > 0)) {
		return [{x: x0, y: y0, elevation}];
	}
	const [normalX, normalY] = [-(y1 - y0) / length, (x1 - x0) / length];
	const side = Math.sign((origin.x - x0) * normalX + (origin.y - y0) * normalY) || 1;
	const count = Math.max(1, Math.ceil(length / (wall.parent.dimensions.size / 2)));
	return Array.from({length: count + 1}, (_, index) => ({
		x: x0 + ((x1 - x0) * index) / count + side * normalX * DOOR_POINT_OFFSET,
		y: y0 + ((y1 - y0) * index) / count + side * normalY * DOOR_POINT_OFFSET,
		elevation
	}));
}

// Opening a door with the system's door reach enforcement needs some point of it within manipulate reach (at least 5 feet),
// with the reach exception, at a height it spans, and no movement wall between. Replaces the system's check of its ends and
// middle at the token's own height; core's handler opens it.
export function openDoorWithinReach(wrapped, control, event) {
	const wall = control.wall.document;
	const requiresReach = game.pf2e?.settings?.automation?.reachEnforcement?.has('doors');
	if (event.button !== 0 || !requiresReach || wall.isOwner || !game.user.can('WALL_DOORS') || game.paused) {
		return wrapped(event);
	}
	const isInReach = reachingTokens(canvas.tokens).some(token => {
		const reach = Math.max(token.actor.system.attributes.reach.manipulate, 5);
		const points = doorReachPoints(wall, token).filter(point => token.distanceTo(point, {reach}) <= reach);
		return points.length > 0 && isAnyPointUnblocked(token, points);
	});
	if (!isInReach) {
		ui.notifications.warn('PF2E.Wall.Door.OutOfReach', {localize: true});
		return;
	}
	return foundry.canvas.containers.DoorControl.prototype._onMouseDown.call(control, event);
}

// Opening a loot or corpse sheet needs the target within manipulate reach, with the reach exception, and no movement wall
// between. Replaces the system's square-only check: its secret token rule is kept here and core's handler opens the sheet.
export function openTokenWithinReach(wrapped, token, event) {
	if (token.document.isSecret) {
		return;
	}
	const reachEnforcement = game.pf2e?.settings?.automation?.reachEnforcement;
	const requiresReach = reachEnforcement?.has(token.actor?.isOfType('loot') ? (token.actor.isLoot ? 'loot' : 'merchants') : 'corpses');
	if (requiresReach && !token.document.isOwner && token.actor?.isLootableBy(game.user)) {
		const isInReach = reachingTokens(token.layer).some(userToken => {
			const reach = userToken.actor.system.attributes.reach.manipulate;
			return userToken.distanceTo(token, {reach}) <= reach && isAnyPointUnblocked(userToken, [tokenDocuments.tokenCenterMiddle(token)]);
		});
		if (!isInReach) {
			const isCreature = token.actor.isOfType('creature');
			const name = token.document.playersCanSeeName ? token.document.name : game.i18n.localize(`PF2E.Token.Mystified.The${isCreature ? 'Creature' : 'Object'}`);
			ui.notifications.warn('PF2E.Token.OutOfReach', {format: {token: name}});
			return;
		}
	}
	return foundry.canvas.placeables.Token.prototype._onClickLeft2.call(token, event);
}

export function snapTinyToken(wrapped, tokenDocument, data) {
	const snapped = wrapped(data);
	const {x, y, width, height} = {
		x: tokenDocument.x,
		y: tokenDocument.y,
		width: tokenDocument.width,
		height: tokenDocument.height,
		...data
	};
	const grid = tokenDocument.scene?.grid;
	if (!grid?.isHexagonal || width >= 1 || height >= 1) {
		return snapped;
	}
	const halfWidth = (width * grid.size) / 2;
	const halfHeight = (height * grid.size) / 2;
	const tokenCenterPoint = {x: x + halfWidth, y: y + halfHeight};
	const cellCenter = grid.getCenterPoint(tokenCenterPoint);
	const squaredDistanceToToken = point => (point.x - tokenCenterPoint.x) ** 2 + (point.y - tokenCenterPoint.y) ** 2;
	let nearest = cellCenter;
	let nearestSquaredDistance = squaredDistanceToToken(cellCenter);
	for (const corner of grid.getVertices(tokenCenterPoint)) {
		const candidate = {x: (cellCenter.x + corner.x) / 2, y: (cellCenter.y + corner.y) / 2};
		const candidateSquaredDistance = squaredDistanceToToken(candidate);
		if (candidateSquaredDistance < nearestSquaredDistance) {
			nearest = candidate;
			nearestSquaredDistance = candidateSquaredDistance;
		}
	}
	return {...snapped, x: nearest.x - halfWidth, y: nearest.y - halfHeight};
}

export function install() {
	Hooks.on('preCreateToken', enforceSizeOnCreate);
}

// Whole numbers, or 1/2 for tiny tokens on gridded scenes; at least 1/2 on gridless ones.
function enforcedSizes(token, data) {
	const merged = {...token._source, ...data, scene: token.parent};
	const sizes = {};
	if (typeof data.width === 'number') {
		sizes.width = tokenDocuments.tokenWidth(merged);
	}
	if (typeof data.height === 'number') {
		sizes.height = tokenDocuments.tokenHeight(merged);
	}
	if (typeof data.depth === 'number') {
		sizes.depth = tokenDocuments.tokenDepth(merged);
	}
	return sizes;
}

function sizeEnforcementChanges(token, data) {
	const changes = {};
	for (const [key, size] of Object.entries(enforcedSizes(token, data))) {
		if (size !== data[key]) {
			changes[key] = size;
		}
	}
	if ('width' in changes || 'height' in changes) {
		const position = {...token._source, ...data};
		const snapped = token.getSnappedPosition({...position, ...changes});
		if (snapped.x !== position.x) {
			changes.x = snapped.x;
		}
		if (snapped.y !== position.y) {
			changes.y = snapped.y;
		}
	}
	return changes;
}

function enforceSizeOnCreate(token, data, options, userId) {
	if (game.user.id !== userId) {
		return;
	}
	const changes = sizeEnforcementChanges(token, token._source);
	if (!foundry.utils.isEmpty(changes)) {
		token.updateSource(changes);
	}
}

export function enforceEffectDimensions(wrapped, token, phase) {
	const result = wrapped(phase);
	if (token.overrides) {
		Object.assign(token.overrides, enforcedSizes(token, token.overrides));
	}
	return result;
}

export function enforceTokenSize(wrapped, token, changed, options, user) {
	if (user.id === game.user.id) {
		Object.assign(changed, sizeEnforcementChanges(token, changed));
	}
	return wrapped(changed, options, user);
}
