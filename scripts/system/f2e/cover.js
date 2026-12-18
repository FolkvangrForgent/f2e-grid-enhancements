// Cover by the rules as written (Player Core 424): a line from the centre of the attacker's space to the centre of the
// target's, here in 3D between the centres of their volumes. Through a wall or barrier that blocks movement (one that could
// block a weapon), the target has standard cover; otherwise through another creature, lesser cover, or standard when that
// creature is two or more sizes larger than both. A wall marked Arrow Slit is the rules' example of extreme cover: someone
// beside it shoots through without penalty, and anyone else faces greater cover.
// Each provider of cover, barriers (walls and regions blocking movement) and tokens (creatures, not ones hidden from players),
// is set to none, the rules' Centre Line above, or Raycast: how much of the target it hides from the attacker (of the points
// over the target's surface, the share no ray reaches from the best place in the attacker's space), as the GM rules in the
// rules' examples (greater cover for a target barely seen past the corners of a building, or through an arrow slit drawn as
// a gap, which an attacker beside it sees out through). Raycasting gives the highest of its checked levels whose share hidden
// is reached, and never the centre line's answer (nor Arrow Slit's, a centre line marking). Creatures raycast keep the rules'
// sizes unless Creature Size Rule is off. With barriers raycast, all of the target hidden by them is no line of effect, and
// none of it (with no cover) a clear line of effect.
// - The cover between tokens is kept as token marks, which rolls and the rest read (cover-effects.js).
// - Hovering a token while one of yours is controlled shows the cover it has from that token.
// - Attack rolls (strikes and spell attacks) give the target the system's Cover effect at that level for the roll only, as an
//   ephemeral effect from the attacker (as flanking makes a target off-guard). A Cover effect on the target itself stays its
//   own. The roll's window can change it, and no line of effect is full cover there (cover-choice.js).
// - The GM can set the cover one token has from another instead (relations.js).
// - Reflex saves against areas and Stealth checks to Hide or Sneak add it to the roll itself (cover-checks.js).
// - The module's Take Cover effect (packs/system/f2e/take-cover) on the target raises the cover it has from each attacker. The
//   effect itself gives what does not depend on the attacker.

import * as constants from '../../constants.js';
import * as levelDocuments from '../../documents/levels.js';
import * as tokenDocuments from '../../documents/token.js';
import * as logs from '../../foundry/log.js';
import * as patches from '../../foundry/patch.js';
import * as settings from '../../foundry/setting.js';
import * as raycast from '../../raycast.js';
import * as relations from './relations.js';
import * as rollTokens from './roll-tokens.js';

export const SETTING_KEY = 'system.f2e.cover.automatic';
// how barriers and tokens give cover: 'none', 'line' (the rules' centre line) or 'raycast'
const PROVIDERS = ['none', 'line', 'raycast'];
// the levels raycasting each provider can give, each by a checkbox and the share hidden (percent) it is reached at; greater
// cover from creatures is off by default, as the rules give at most standard
const RAYCAST_LEVELS = {barrier: ['lesser', 'standard', 'greater'], token: ['lesser', 'standard', 'greater']};
const isCheckedByDefault = (provider, level) => !(provider === 'token' && level === 'greater');
const DEFAULT_HIDDEN_PERCENTS = {barrier: {lesser: 25, standard: 50, greater: 75}, token: {lesser: 20, standard: 50, greater: 75}};
const providerKey = provider => `system.f2e.cover.${provider}`;
// whether raycast creatures give more than lesser cover only when two or more sizes larger than both ends, as in the rules: in
// line, a creature hides all of a target its size or smaller, so the share hidden does not tell their sizes
const SIZE_RULE_KEY = 'system.f2e.cover.token-size-rule';
// whether barriers and creatures giving the same level of cover give one level above it; otherwise the higher counts, as in the
// rules
const STEP_KEY = 'system.f2e.cover.combine-step';
// places to a side of the grid over the attacker's space rays start from
const ORIGINS_KEY = 'system.f2e.cover.raycast-origins';
const raycastCheckedKey = (provider, level) => `${providerKey(provider)}-${level}`;
const raycastHiddenKey = (provider, level) => `${providerKey(provider)}-${level}-hidden`;

// SF2e has the same effect in its own compendium
const coverEffectUuid = () => `Compendium.${game.system.id}.other-effects.Item.I9lfZUiCwMiGogVi`;
const TAKE_COVER_SLUG = 'effect-take-cover';
const takeCoverEffectUuid = () => `Compendium.${constants.MODULE_ID}.take-cover-${game.system.id}.Item.Tc7nQ2vLx9KdRm4E`;
export const BONUS_BY_LEVEL = {lesser: 1, standard: 2, greater: 4};
const COVER_ORDER = [null, 'lesser', 'standard', 'greater'];
export const NO_LINE_OF_EFFECT = 'no-line-of-effect';
export const CLEAR_LINE_OF_EFFECT = 'clear-line-of-effect';
const higherCover = (first, second) => (COVER_ORDER.indexOf(second) > COVER_ORDER.indexOf(first) ? second : first);
const ARROW_SLIT_FLAG = 'arrow-slit';
// the system's sizes, smallest first (data.ts SIZES)
const SIZES = ['tiny', 'sm', 'med', 'lg', 'huge', 'grg'];
// below every size for none (the origin of an area)
const sizeIndex = token => (token ? SIZES.indexOf(token.actor?.size ?? 'med') : -1);
export const isEnabled = () => settings.get(SETTING_KEY);
export const levelLabel = level => game.i18n.localize(`f2e-grid-enhancements.general.cover.${level}`);
// the system's own names of the levels its Cover effect has
const SYSTEM_LEVEL_KEYS = {lesser: 'Lesser', standard: 'Standard', greater: 'Greater'};
export const systemLevelLabel = level => game.i18n.localize(`PF2E.SpecificRule.Cover.${SYSTEM_LEVEL_KEYS[level]}`);

const isArrowSlit = document => document?.documentName === 'Wall' && !!document.getFlag(constants.MODULE_ID, ARROW_SLIT_FLAG);

// Whether a point is at the edge of the token's space (within a tenth of a grid space), as a wall it stands beside is.
function isBeside(token, point) {
	const {size} = token.parent.grid;
	const margin = size / 10;
	const width = tokenDocuments.tokenWidth(token) * size;
	const height = tokenDocuments.tokenHeight(token) * size;
	return point.x >= token.x - margin && point.x <= token.x + width + margin && point.y >= token.y - margin && point.y <= token.y + height + margin;
}

// The cover the walls and barriers the line crosses give: none, standard, or greater through an arrow slit the attacker is
// not beside (an area's origin, with no attacker, is beside none).
function barrierCover(scene, origin, destination, attacker, activeLevels) {
	let cover = null;
	for (const hit of raycast.raycastBarriers(scene, origin, destination, {edgeRestrictionType: 'move', activeLevels})) {
		if (!hit.blocked) {
			continue;
		}
		if (isArrowSlit(hit.document)) {
			if (!attacker || !isBeside(attacker, hit.point)) {
				cover = 'greater';
			}
			continue;
		}
		cover = higherCover(cover, 'standard');
	}
	return cover;
}

// Points over the surface of the target's volume, as auras test a shell of points but denser, to tell a sliver seen past a
// corner or through a slit: eight per grid space across its top and bottom (inside its shape) and around its sides, each a
// pixel in from the outline and a hundredth of its depth in from top and bottom, so a wall along its edge is not on them.
const POINTS_PER_SPACE = 8;
const ELLIPSE_SIDES = 64;

function footprintOutline(shapeData) {
	if (shapeData.type === 'polygon') {
		return shapeData.points;
	}
	if (shapeData.type === 'ellipse') {
		const {x, y, radiusX, radiusY} = shapeData;
		return Array.from({length: ELLIPSE_SIDES}, (_, index) => {
			const angle = (index / ELLIPSE_SIDES) * 2 * Math.PI;
			return [x + radiusX * Math.cos(angle), y + radiusY * Math.sin(angle)];
		}).flat();
	}
	const {x, y, width, height} = shapeData;
	return [x, y, x + width, y, x + width, y + height, x, y + height];
}

function volumePoints(target) {
	const {size, distance} = target.parent.grid;
	const outline = footprintOutline(tokenDocuments.tokenShapeData(target));
	const polygon = new PIXI.Polygon(outline);
	const bounds = polygon.getBounds();
	const center = {x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2};
	const step = size / POINTS_PER_SPACE;
	const bottom = tokenDocuments.tokenBottom(target);
	const top = tokenDocuments.tokenTop(target);
	const inset = (top - bottom) / 100;
	const points = [];
	// top and bottom
	for (let y = bounds.y + step / 2; y < bounds.bottom; y += step) {
		for (let x = bounds.x + step / 2; x < bounds.right; x += step) {
			if (polygon.contains(x, y)) {
				points.push({x, y, elevation: bottom + inset}, {x, y, elevation: top - inset});
			}
		}
	}
	// sides: along the outline every step, a pixel toward the centre, at every step up
	const elevationSteps = Math.max(1, Math.round(((top - bottom) / distance) * POINTS_PER_SPACE));
	for (let index = 0; index < outline.length; index += 2) {
		const [ax, ay] = [outline[index], outline[index + 1]];
		const [bx, by] = [outline[(index + 2) % outline.length], outline[(index + 3) % outline.length]];
		const sideSteps = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
		for (let sideStep = 0; sideStep < sideSteps; sideStep++) {
			const fraction = (sideStep + 0.5) / sideSteps;
			let x = ax + (bx - ax) * fraction;
			let y = ay + (by - ay) * fraction;
			const toCenter = Math.hypot(center.x - x, center.y - y) || 1;
			x += (center.x - x) / toCenter;
			y += (center.y - y) / toCenter;
			for (let elevationStep = 0; elevationStep < elevationSteps; elevationStep++) {
				points.push({x, y, elevation: bottom + inset + ((top - bottom - 2 * inset) * (elevationStep + 0.5)) / elevationSteps});
			}
		}
	}
	return points;
}

// Where the attacker can attack from: its centre and a grid of Raycast Origins to a side over its space, from near its edges
// (a twentieth in) across (inside its shape), at its middle, as a creature attacks from anywhere in its space (one peeking
// past a corner from its edge). One to a side is its centre alone.
const ORIGIN_EDGE_INSET = 0.05;
function originFractions() {
	const count = settings.get(ORIGINS_KEY);
	return count <= 1 ? [0.5] : Array.from({length: count}, (_, index) => ORIGIN_EDGE_INSET + ((1 - 2 * ORIGIN_EDGE_INSET) * index) / (count - 1));
}

function attackOrigins(attacker) {
	const center = tokenDocuments.tokenCenterMiddle(attacker);
	const outline = footprintOutline(tokenDocuments.tokenShapeData(attacker));
	const bounds = new PIXI.Polygon(outline).getBounds();
	const polygon = new PIXI.Polygon(outline);
	const origins = [{x: center.x, y: center.y, elevation: center.elevation}];
	const fractions = originFractions();
	for (const fractionY of fractions) {
		for (const fractionX of fractions) {
			const x = bounds.x + bounds.width * fractionX;
			const y = bounds.y + bounds.height * fractionY;
			const isCenter = Math.abs(x - center.x) < 1e-6 && Math.abs(y - center.y) < 1e-6;
			if (!isCenter && polygon.contains(x, y)) {
				origins.push({x, y, elevation: center.elevation});
			}
		}
	}
	return origins;
}

// Whether a token stops a ray as cover: a creature other than the two ends, not hidden from players.
const isCoverToken = (document, attacker, target) => document !== attacker && document !== target && !document.hidden && !!document.actor?.isOfType('creature');

// What cover is measured from: a token, or the origin of an area (no token).
const tokenSource = token => ({token, scene: token.parent, level: token.level, center: tokenDocuments.tokenCenterMiddle(token), origins: () => attackOrigins(token)});
const pointSource = (scene, level, point) => ({token: null, scene, level, center: point, origins: () => [point]});

// The rays from each place cover is measured from to each point over the target's volume, all of one place's together.
function raysBetween(source, target, activeLevels) {
	const {token: attacker, scene} = source;
	const points = volumePoints(target);
	const rays = source.origins().flatMap(origin => points.map(point => [origin, point]));
	return {attacker, target, scene, activeLevels, rays, pointCount: points.length};
}

// Whether each ray is stopped, by barriers (blocking movement) or by creatures.
const raysHiddenByBarriers = ({scene, rays, activeLevels}) => raycast.firstBlocks(scene, rays, {edgeRestrictionType: 'move', activeLevels, sources: false}).map(block => block !== null);
// By any creature (`any`), and by those much larger than both ends (`muchLarger`).
function raysHiddenByTokens({scene, rays, activeLevels, attacker, target}) {
	const any = [];
	const muchLarger = [];
	for (const spans of raycast.raycastTokensBatch(scene, rays, {activeLevels})) {
		const creatures = spans.filter(({document}) => isCoverToken(document, attacker, target));
		any.push(creatures.length > 0);
		muchLarger.push(creatures.some(({document}) => isMuchLarger(document, attacker, target)));
	}
	return {any, muchLarger};
}

// Of the points over the target's volume, the smallest share hidden from one place in the attacker's space.
function leastHiddenShare(hidden, pointCount) {
	let least = 1;
	for (let start = 0; start < hidden.length; start += pointCount) {
		let count = 0;
		for (let index = start; index < start + pointCount; index++) {
			if (hidden[index]) {
				count++;
			}
		}
		least = Math.min(least, count / pointCount);
	}
	return least;
}

// Two or more sizes larger than both.
const isMuchLarger = (creature, attacker, target) => sizeIndex(creature) >= Math.max(sizeIndex(attacker), sizeIndex(target)) + 2;

// The cover creatures the centre line passes through give: lesser, or standard when one is two or more sizes larger than both.
function lineCreatureCover(scene, origin, destination, attacker, target, activeLevels) {
	let cover = null;
	for (const {document} of raycast.raycastTokens(scene, origin, destination, {activeLevels})) {
		if (isCoverToken(document, attacker, target)) {
			cover = higherCover(cover, isMuchLarger(document, attacker, target) ? 'standard' : 'lesser');
		}
	}
	return cover;
}

const raycastLevelChecked = (provider, level) => settings.get(raycastCheckedKey(provider, level));

// The highest level of the provider's checked ones whose share hidden is reached, or null.
function raycastCover(provider, hiddenShare, levels = RAYCAST_LEVELS[provider]) {
	// a share is a count over the points, so a hair under a whole percent is that percent
	const hiddenPercent = hiddenShare * 100 + 1e-9;
	let cover = null;
	for (const level of levels) {
		if (raycastLevelChecked(provider, level) && hiddenPercent >= settings.get(raycastHiddenKey(provider, level))) {
			cover = level;
		}
	}
	return cover;
}

// The cover raycast creatures give.
function raycastCreatureCover({any, muchLarger}, pointCount) {
	if (!settings.get(SIZE_RULE_KEY)) {
		return raycastCover('token', leastHiddenShare(any, pointCount));
	}
	return higherCover(raycastCover('token', leastHiddenShare(any, pointCount), ['lesser']), raycastCover('token', leastHiddenShare(muchLarger, pointCount)));
}

// 'greater', 'standard', 'lesser' or null; with barriers raycast, NO_LINE_OF_EFFECT when no ray reaches the target, and
// CLEAR_LINE_OF_EFFECT for no cover when every ray does. Raised when the target has taken cover. Worked out for the token marks
// kept of it (cover-effects.js), which everything between two tokens reads instead.
export function calculateCover(attacker, target) {
	if (!attacker.parent || attacker.parent !== target.parent || attacker === target) {
		return null;
	}
	return coverTaken(target.actor, coverInTheWay(tokenSource(attacker), target));
}

// The cover the attacker's token marks give the target: 'greater', 'standard', 'lesser', NO_LINE_OF_EFFECT or null.
export function coverBetween(attacker, target) {
	const attackerDocument = tokenDocuments.asTokenDocument(attacker);
	const targetDocument = tokenDocuments.asTokenDocument(target);
	const coverSet = relations.coverSet(attackerDocument, targetDocument);
	if (coverSet) {
		return coverTaken(targetDocument.actor, coverSet === 'none' ? null : coverSet);
	}
	const mark = relations.coverMark(attackerDocument, targetDocument);
	return mark === 'full' ? NO_LINE_OF_EFFECT : mark;
}

// The same from an area's point of origin, {x, y, elevation}, on a level.
export const coverFromPoint = (level, point, target) => coverTaken(target.actor, coverInTheWay(pointSource(target.parent, level, point), target));

// Take Cover: greater cover for a target with standard cover, else standard. Prone with nothing in the way it is only cover
// against ranged attacks, which the effect gives. It does not change what has no line of effect.
function coverTaken(actor, cover) {
	if (cover === NO_LINE_OF_EFFECT || !hasTakenCover(actor)) {
		return cover;
	}
	if (cover === 'standard' || cover === 'greater') {
		return 'greater';
	}
	return cover !== 'lesser' && actor.hasCondition('prone') ? cover : 'standard';
}

export const isTakeCover = item => item.type === 'effect' && item.slug === TAKE_COVER_SLUG;
const hasTakenCover = actor => !!actor?.itemTypes.effect.some(isTakeCover);

// Take Cover's effect does nothing while Automatic Cover is off, its own bonuses included.
function skipTakeCoverRules(wrapped, item, ...args) {
	if (isTakeCover(item) && !isEnabled()) {
		item.rules = [];
		return item.rules;
	}
	return wrapped(...args);
}

// Actors are prepared again with or without its bonuses, unlinked tokens' own too.
function prepareTakenCover() {
	const tokenActors = game.scenes.contents.flatMap(scene => scene.tokens.filter(token => !token.actorLink).map(token => token.actor));
	for (const actor of [...game.actors, ...tokenActors]) {
		if (hasTakenCover(actor)) {
			actor.reset();
		}
	}
}

// The system's Take Cover action (game.pf2e.actions, for macros and other modules) gives the module's effect while Automatic
// Cover is on, and the system's own while it is off. The system reads the action's effect at each use.
function giveTakeCoverByAction() {
	const action = game.pf2e?.actions?.get?.('take-cover');
	if (!action) {
		logs.warn('the Take Cover action of game.pf2e.actions was not found');
		return;
	}
	const systemEffect = action.effect;
	Object.defineProperty(action, 'effect', {configurable: true, enumerable: true, get: () => (isEnabled() ? takeCoverEffectUuid() : systemEffect)});
}

function coverInTheWay(source, target) {
	const {token: attacker, scene, center: origin} = source;
	const destination = tokenDocuments.tokenCenterMiddle(target);
	const activeLevels = levelDocuments.levelConnectedIdentifiers(scene.levels.get(source.level), true);
	const barrierProvider = settings.get(providerKey('barrier'));
	const tokenProvider = settings.get(providerKey('token'));
	const isRaycast = barrierProvider === 'raycast' || tokenProvider === 'raycast';
	const rays = isRaycast ? raysBetween(source, target, activeLevels) : null;
	let cover = null;
	let clear = false;
	if (barrierProvider === 'line') {
		cover = barrierCover(scene, origin, destination, attacker, activeLevels);
	} else if (barrierProvider === 'raycast') {
		const share = leastHiddenShare(raysHiddenByBarriers(rays), rays.pointCount);
		// none reached is no line of effect (a target entirely behind a wall), which cover does not decide
		if (share >= 1) {
			return NO_LINE_OF_EFFECT;
		}
		clear = share <= 0;
		cover = raycastCover('barrier', share);
	}
	if (cover === 'greater' || tokenProvider === 'none') {
		return cover ?? (clear ? CLEAR_LINE_OF_EFFECT : null);
	}
	const creatureCover = tokenProvider === 'raycast' ? raycastCreatureCover(raysHiddenByTokens(rays), rays.pointCount) : lineCreatureCover(scene, origin, destination, attacker, target, activeLevels);
	let combined = higherCover(cover, creatureCover);
	if (cover && cover === creatureCover && settings.get(STEP_KEY)) {
		combined = COVER_ORDER[Math.min(COVER_ORDER.indexOf(combined) + 1, COVER_ORDER.length - 1)];
	}
	return combined ?? (clear ? CLEAR_LINE_OF_EFFECT : null);
}

// The Arrow Slit option on a wall's window, in a Cover box of its own.
function addArrowSlitField(wallConfig, element) {
	if (element.querySelector(`[name="flags.${constants.MODULE_ID}.${ARROW_SLIT_FLAG}"]`)) {
		return;
	}
	const field = new foundry.data.fields.BooleanField({
		label: game.i18n.localize('f2e-grid-enhancements.general.cover.arrow-slit.name'),
		hint: game.i18n.localize('f2e-grid-enhancements.general.cover.arrow-slit.hint')
	});
	const group = field.toFormGroup({}, {name: `flags.${constants.MODULE_ID}.${ARROW_SLIT_FLAG}`, value: isArrowSlit(wallConfig.document)});
	const fieldset = document.createElement('fieldset');
	fieldset.innerHTML = `<legend>${game.i18n.localize('f2e-grid-enhancements.general.cover.title')}</legend>`;
	fieldset.append(group);
	element.querySelector('footer.form-footer')?.before(fieldset);
	wallConfig.setPosition?.({height: 'auto'});
}

// Rolls

const AUTOMATIC_COVER_FLAG = 'automatic-cover';
export const isAutomaticCoverItem = item => !!item?.flags?.[constants.MODULE_ID]?.[AUTOMATIC_COVER_FLAG];

let coverEffectSource = null;
async function coverEffectOf(level) {
	coverEffectSource ??= (await fromUuid(coverEffectUuid()))?.toObject() ?? null;
	if (!coverEffectSource) {
		return null;
	}
	// an ephemeral effect cannot prompt: the level is chosen here, which the effect's other rules read
	const source = foundry.utils.deepClone(coverEffectSource);
	source.system.rules = source.system.rules.filter(rule => rule.key !== 'ChoiceSet');
	// the rules read flags.system, the system's alias of its own flags, where the selection is kept
	foundry.utils.setProperty(source, `flags.${game.system.id}.rulesSelections.cover`, {bonus: BONUS_BY_LEVEL[level], level});
	foundry.utils.setProperty(source, `flags.${constants.MODULE_ID}.${AUTOMATIC_COVER_FLAG}`, true);
	// named as the system names it once its level is chosen
	source.name = `${source.name} (${systemLevelLabel(level)})`;
	// the system would drop the level from a label taken from the name
	for (const rule of source.system.rules.filter(({key}) => key === 'FlatModifier')) {
		rule.label = levelLabel(level);
	}
	return source;
}

function coverEphemeralEffect(actor) {
	return async ({test = []} = {}) => {
		if (!isEnabled()) {
			return null;
		}
		const {attacker, target} = rollTokens.attackTokens(actor, test);
		const level = target ? coverBetween(attacker, target) : null;
		// no line of effect is no bonus to add: it is a miss (cover-choice.js)
		return level in BONUS_BY_LEVEL ? coverEffectOf(level) : null;
	};
}

// The system rebuilds an actor's synthetics each time it prepares it.
export function addToAttacks(actor) {
	if (actor.synthetics?.ephemeralEffects && actor.isOfType('creature')) {
		const synthetics = (actor.synthetics.ephemeralEffects['attack-roll'] ??= {target: [], origin: []});
		synthetics.target.push(coverEphemeralEffect(actor));
	}
}

// Hover

const LABEL_NAME = 'f2eCover';

function removeLabel(token) {
	token.getChildByName?.(LABEL_NAME)?.destroy();
}

// Above the token's own tooltip (its elevation).
function showLabel(token, text) {
	removeLabel(token);
	const style = CONFIG.canvasTextStyle.clone();
	style.fontSize = Math.max(Math.round(canvas.dimensions.size * 0.18), 14);
	const label = new foundry.canvas.containers.PreciseText(text, style);
	label.name = LABEL_NAME;
	label.anchor.set(0.5, 1);
	const tooltip = token.tooltip;
	label.position.set(token.w / 2, tooltip?.visible && tooltip.text ? tooltip.y - tooltip.height - 2 : -4);
	token.addChild(label);
}

// The one token the user has controlled, measuring from it.
const measuringToken = () => (canvas.tokens.controlled.length === 1 ? canvas.tokens.controlled[0] : null);

function onHoverToken(token, hovered) {
	removeLabel(token);
	if (!hovered) {
		return;
	}
	const attacker = measuringToken();
	if (!attacker || attacker === token || !token.actor?.isOfType('creature')) {
		return;
	}
	const visibility = relations.visibilityTo(attacker.document, token.document);
	const level = isEnabled() ? coverBetween(attacker, token) : null;
	const lines = [visibility && relations.visibilityLabel(visibility), level && levelLabel(level)].filter(Boolean);
	if (lines.length) {
		showLabel(token, lines.join('\n'));
	}
}

export function register() {
	const toggle = initial => new foundry.data.fields.BooleanField({required: true, persisted: true, nullable: false, initial});
	settings.register(SETTING_KEY, toggle(true));
	settings.listen(SETTING_KEY, prepareTakenCover);
	// each provider's choice, then the levels raycasting it overrides below it
	for (const [provider, levels] of Object.entries(RAYCAST_LEVELS)) {
		settings.register(
			providerKey(provider),
			new foundry.data.fields.StringField({
				required: true,
				persisted: true,
				nullable: false,
				initial: 'line',
				choices: Object.fromEntries(PROVIDERS.map(value => [value, `f2e-grid-enhancements.setting.system.f2e.cover.provider.${value}`]))
			}),
			{hint: ''}
		);
		for (const level of levels) {
			settings.register(raycastCheckedKey(provider, level), toggle(isCheckedByDefault(provider, level)), {hint: ''});
			settings.register(
				raycastHiddenKey(provider, level),
				new foundry.data.fields.NumberField({required: true, persisted: true, nullable: false, integer: true, min: 0, max: 100, step: 1, initial: DEFAULT_HIDDEN_PERCENTS[provider][level]}),
				{hint: ''}
			);
		}
	}
	settings.register(SIZE_RULE_KEY, toggle(true));
	settings.register(STEP_KEY, toggle(false));
	settings.register(ORIGINS_KEY, new foundry.data.fields.NumberField({required: true, persisted: true, nullable: false, integer: true, min: 1, max: 9, step: 1, initial: 5}));
}

// Each level raycasting a provider can give on one line: its checkbox, then a slider for the share hidden it is reached at;
// shown only while that provider is raycast, and the slider greyed out while the level is unchecked (a hidden or disabled
// field keeps its value: hidden ones are still submitted, disabled ones not).
function arrangeRaycastSettings(_app, element) {
	const input = key => element.querySelector(`[name="${constants.MODULE_ID}.${key}"]`);
	for (const [provider, levels] of Object.entries(RAYCAST_LEVELS)) {
		const select = input(providerKey(provider));
		if (!select) {
			continue;
		}
		const rows = [];
		for (const level of levels) {
			const checkbox = input(raycastCheckedKey(provider, level));
			const slider = input(raycastHiddenKey(provider, level));
			if (!checkbox || !slider) {
				continue;
			}
			const sliderGroup = slider.closest('.form-group');
			if (sliderGroup && sliderGroup !== checkbox.closest('.form-group')) {
				const percent = document.createElement('span');
				percent.textContent = game.i18n.localize('f2e-grid-enhancements.general.cover.hidden-percent');
				percent.style.flex = '0 0 auto';
				slider.style.flex = '1';
				checkbox.after(slider, percent);
				sliderGroup.remove();
			}
			rows.push({checkbox, slider, group: checkbox.closest('.form-group')});
		}
		const sizeRule = provider === 'token' ? input(SIZE_RULE_KEY)?.closest('.form-group') : null;
		const update = () => {
			const isRaycast = select.value === 'raycast';
			if (sizeRule) {
				sizeRule.style.display = isRaycast ? '' : 'none';
			}
			for (const {checkbox, slider, group} of rows) {
				group.style.display = isRaycast ? '' : 'none';
				slider.disabled = !checkbox.checked;
			}
		};
		select.addEventListener('change', update);
		for (const {checkbox} of rows) {
			checkbox.addEventListener('change', update);
		}
		update();
	}
	// Raycast Origins only while either provider is raycast
	const origins = input(ORIGINS_KEY)?.closest('.form-group');
	const selects = Object.keys(RAYCAST_LEVELS)
		.map(provider => input(providerKey(provider)))
		.filter(Boolean);
	if (origins) {
		const update = () => (origins.style.display = selects.some(select => select.value === 'raycast') ? '' : 'none');
		for (const select of selects) {
			select.addEventListener('change', update);
		}
		update();
	}
}

export function install() {
	patches.add('CONFIG.Item.documentClass.prototype.prepareRuleElements', skipTakeCoverRules);
	Hooks.once('ready', giveTakeCoverByAction);
	Hooks.on('hoverToken', onHoverToken);
	Hooks.on('renderWallConfig', addArrowSlitField);
	Hooks.on('renderSettingsConfig', arrangeRaycastSettings);
	// what was measured on hover goes when either token changes
	Hooks.on('controlToken', () => {
		for (const token of canvas.tokens.placeables) {
			removeLabel(token);
		}
	});
	Hooks.on('updateToken', document => removeLabel(document.object ?? {}));
}
