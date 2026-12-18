// The cover worked out for checks it helps the one rolling: Reflex saves against areas, and Stealth checks to Hide or Sneak.
// Only standard and greater cover do, as lesser cover helps AC alone.
// - A save measures it from the area's point of origin: of the area placed for what is saved against, else from the creature
//   it comes from, when its areas start there (an emanation, cone or line). Without either, none is worked out.
// - A Stealth check is one roll against every observer, so it has the least cover from any of them: the tokens targeted, else
//   the opponents in the scene that the one rolling can see (all of them for a GM), as the bonus would give away others.
//   Those with no line of effect do not count.

import * as tokenDocuments from '../../documents/token.js';
import * as cover from './cover.js';

const HELPED_BY = ['standard', 'greater'];
const AREAS_FROM_CREATURE = ['emanation', 'cone', 'line'];
const SHAPES_FROM_ORIGIN = ['circle', 'cone', 'line'];

const hasOption = (context, option) => new Set(context.options ?? []).has(option);

// The shape of the area an item makes: a spell's or an NPC attack's own, or a weapon's as the system works it out.
function itemAreaShape(item) {
	if (item?.system?.area?.type) {
		return item.system.area.type;
	}
	if (item?.type !== 'weapon') {
		return null;
	}
	if (item.baseType === 'grenade') {
		return 'burst';
	}
	const {value = [], config} = item.system.traits ?? {};
	return value.includes('automatic') ? 'cone' : (config?.area?.type ?? null);
}

// The system does not mark saves against area and automatic fire as against an area, so those are told by their weapon.
const isAgainstArea = context => hasOption(context, 'area-effect') || (['weapon', 'melee'].includes(context.item?.type) && !!itemAreaShape(context.item));

function choiceOf(level) {
	// the roll is made, so the area or the observer is taken to reach it, past the most cover there is
	if (level === cover.NO_LINE_OF_EFFECT) {
		return 'greater';
	}
	return HELPED_BY.includes(level) ? level : 'none';
}

// The area placed last for the item, or for the actor when the save names no item; one the token is in before others.
function placedArea(context, saver, originActor) {
	const flagsOf = region => region.flags[game.system.id];
	const itemUuid = context.item?.uuid;
	const areas = saver.parent.regions.filter(region => {
		const origin = flagsOf(region)?.areaShape ? flagsOf(region).origin : null;
		return !!origin && (itemUuid ? origin.uuid === itemUuid : !!originActor && origin.actor === originActor.uuid);
	});
	return areas.findLast(region => region.tokens?.has(saver)) ?? areas.at(-1) ?? null;
}

function areaOrigin(area, saver, originToken) {
	const [shape] = area.shapes;
	const {x, y} = SHAPES_FROM_ORIGIN.includes(shape?.type) ? shape : area.bounds.center;
	const {bottom, top} = area.elevation;
	if (Number.isFinite(bottom) && Number.isFinite(top)) {
		return {x, y, elevation: (bottom + top) / 2};
	}
	// the system places areas at no height: at the creature's where they start from it, else level with the one saving
	const isFromCreature = originToken && AREAS_FROM_CREATURE.includes(area.flags[game.system.id].areaShape);
	return {x, y, elevation: tokenDocuments.tokenCenterMiddle(isFromCreature ? originToken : saver).elevation};
}

function saveCover(context) {
	const saver = context.target?.token ?? context.token;
	if (!saver?.parent) {
		return null;
	}
	const token = context.origin?.token;
	const originToken = token && token !== saver && token.parent === saver.parent ? token : null;
	const area = placedArea(context, saver, token?.actor ?? context.origin?.actor);
	const areaShape = area ? area.flags[game.system.id].areaShape : itemAreaShape(context.item);
	if (originToken && (areaShape === 'emanation' || (!area && AREAS_FROM_CREATURE.includes(areaShape)))) {
		return choiceOf(cover.coverBetween(originToken, saver));
	}
	if (!area) {
		return 'none';
	}
	const level = !area.levels?.size || area.levels.has(saver.level) ? saver.level : area.levels.first();
	return choiceOf(cover.coverFromPoint(level, areaOrigin(area, saver, originToken), saver));
}

function observersOf(hider) {
	const isOther = token => token !== hider && token.parent === hider.parent && !!token.actor?.isOfType('creature');
	const targets = Array.from(game.user.targets, target => target.document).filter(isOther);
	if (targets.length) {
		return targets;
	}
	const alliance = hider.actor?.alliance;
	const isOpponent = token => !!alliance && !!token.actor.alliance && token.actor.alliance !== alliance;
	const isKnown = token => !token.hidden && (game.user.isGM || !!token.object?.visible);
	return hider.parent.tokens.filter(token => isOther(token) && isOpponent(token) && isKnown(token) && !token.actor.isDead);
}

function stealthCover(context) {
	const hider = context.token ?? context.origin?.token;
	const observers = hider?.parent ? observersOf(hider) : [];
	if (!observers.length) {
		return null;
	}
	const levels = observers.map(observer => cover.coverBetween(observer, hider)).filter(level => level !== cover.NO_LINE_OF_EFFECT);
	if (!levels.length) {
		return 'greater';
	}
	const choices = levels.map(choiceOf);
	return ['none', ...HELPED_BY].find(choice => choices.includes(choice));
}

// 'none', 'standard' or 'greater' for a check cover helps, or null for any other.
export function calculatedCover(context) {
	const domains = context.domains ?? [];
	if (!cover.isEnabled() || context.isReroll) {
		return null;
	}
	if (context.type === 'saving-throw' && domains.includes('reflex') && isAgainstArea(context)) {
		return saveCover(context);
	}
	if (domains.includes('stealth') && (hasOption(context, 'action:hide') || hasOption(context, 'action:sneak'))) {
		return stealthCover(context);
	}
	return null;
}
