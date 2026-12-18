// What one token (the observer) has of another, set by the GM (relation-window.js): the other's visibility to it (concealed, hidden or undetected)
// and its cover from it, in place of the cover worked out.
// - They are kept as the system's token marks: an effect on the observer's actor for each of the two and each token, with a
//   TokenMark rule. So rolls between them have the system's options for marks too (target:mark:f2e-hidden).
// - In attacks and their damage the target has the visibility's condition for that roll only, and is off-guard to an attacker
//   hidden or undetected to it, as ephemeral effects from the attacker (as flanking makes a target off-guard).
// - Sight does not show the observer's vision a token hidden to it (hearing and other senses still do), and no sense shows it
//   an undetected one, as the system does for everyone with its conditions.

import * as constants from '../../constants.js';
import * as patches from '../../foundry/patch.js';
import * as rollTokens from './roll-tokens.js';

const VISIBILITIES = ['concealed', 'hidden', 'undetected'];
const COVERS = ['none', 'lesser', 'standard', 'greater'];
export const CHOICES = {visibility: VISIBILITIES, cover: COVERS};
const MARK_PREFIX = {visibility: 'f2e-', cover: 'f2e-cover-'};
const RELATION_FLAG = 'relation';
// the flat check an attack against one needs first
const FLAT_CHECK_DC = {concealed: 5, hidden: 11, undetected: 11};
const UNSEEN = ['hidden', 'undetected'];
const ATTACK_DOMAINS = ['attack-roll', 'strike-damage', 'attack-spell-damage'];

const localize = (key, data) => game.i18n.format(`f2e-grid-enhancements.general.relation.${key}`, data);
const capitalized = text => text[0].toUpperCase() + text.slice(1);
const conditionLabel = visibility => game.i18n.localize(`PF2E.ConditionType${capitalized(visibility)}`);
const coverLabel = cover => game.i18n.localize(cover === 'none' ? 'f2e-grid-enhancements.general.relation.no-cover' : `f2e-grid-enhancements.general.cover.${cover}`);
export const choiceLabel = (kind, choice) => (kind === 'visibility' ? conditionLabel(choice) : coverLabel(choice));

// The first of the kind's marks the observer has of the token, or null without one.
function markOf(kind, choices, observer, token) {
	const marks = observer?.actor?.synthetics?.tokenMarks?.get(token?.uuid) ?? [];
	return choices.find(choice => marks.includes(MARK_PREFIX[kind] + choice)) ?? null;
}

export const visibilityTo = (observer, token) => markOf('visibility', VISIBILITIES, observer, token);
// set by the GM or worked out ('full' for no line of effect)
export const coverMark = (observer, token) => markOf('cover', [...COVERS, 'full'], observer, token);
// Of the cover marks, only what the GM set, not what is kept of the cover worked out (cover-effects.js).
export function coverSet(observer, token) {
	const effect = observer?.actor && token ? relationEffects(observer.actor, token.uuid).find(other => relationOf(other).kind === 'cover' && !relationOf(other).calculated) : null;
	return effect ? (COVERS.find(cover => effect.system.rules.some(rule => rule.slug === MARK_PREFIX.cover + cover)) ?? null) : null;
}
export const choiceSet = (kind, observer, token) => (kind === 'cover' ? coverSet(observer, token) : visibilityTo(observer, token));
export const visibilityLabel = visibility => conditionLabel(visibility);
export const flatCheckLabel = visibility => localize('flat-check', {condition: conditionLabel(visibility), dc: FLAT_CHECK_DC[visibility]});

export const relationOf = effect => effect.flags[constants.MODULE_ID]?.[RELATION_FLAG] ?? null;
export const isRelation = item => !!relationOf(item);
export const isCalculatedCover = item => !!relationOf(item)?.calculated;
const relationEffects = (actor, tokenUuid) => actor.itemTypes.effect.filter(effect => relationOf(effect)?.token === tokenUuid);

function effectData(token, kind, choice, isUnidentified) {
	const icon = kind === 'visibility' ? `conditions/${choice}` : 'conditions-2/status_acup';
	return {
		name: `${choiceLabel(kind, choice)}: ${token.name}`,
		img: `systems/${game.system.id}/icons/${icon}.webp`,
		system: {
			rules: [{key: 'TokenMark', slug: MARK_PREFIX[kind] + choice, uuid: token.uuid}],
			// not named to a player it would tell of a creature it has not noticed
			unidentified: isUnidentified
		}
	};
}

const newEffect = (data, relation) =>
	foundry.utils.mergeObject(data, {
		type: 'effect',
		system: {slug: `f2e-${relation.kind}`, duration: {value: -1, unit: 'unlimited', expiry: null, sustained: false}, tokenIcon: {show: false}},
		flags: {[constants.MODULE_ID]: {[RELATION_FLAG]: relation}}
	});

// One of the kind's choices, or null to clear it.
export async function set(observer, token, kind, choice) {
	const {actor} = observer;
	if (!actor || observer === token) {
		return;
	}
	const effects = relationEffects(actor, token.uuid);
	const effect = effects.find(other => relationOf(other).kind === kind && !relationOf(other).calculated);
	if (kind === 'visibility') {
		// the cover's effect names the token too
		for (const coverEffect of effects.filter(other => relationOf(other).kind === 'cover' && !relationOf(other).calculated)) {
			await coverEffect.update({'system.unidentified': choice === 'undetected'});
		}
	}
	if (!choice) {
		await effect?.delete();
		return;
	}
	if (kind === 'cover') {
		// in place of the one worked out
		for (const calculated of effects.filter(isCalculatedCover)) {
			await calculated.delete();
		}
	}
	const isUndetected = (kind === 'visibility' ? choice : visibilityTo(observer, token)) === 'undetected';
	const data = effectData(token, kind, choice, isUndetected);
	if (effect) {
		await effect.update(data);
		return;
	}
	await actor.createEmbeddedDocuments('Item', [newEffect(data, {token: token.uuid, kind})]);
}

// A new effect of cover worked out, for cover-effects.js.
export function calculatedCoverData(token, level, isUnidentified) {
	const data = effectData(token, 'cover', level, isUnidentified);
	data.name = `${game.i18n.format('f2e-grid-enhancements.general.cover.calculated', {cover: coverLabel(level)})}: ${token.name}`;
	return newEffect(data, {token: token.uuid, kind: 'cover', calculated: true});
}

// Rolls

const conditionSource = (slug, name) => game.pf2e.ConditionManager.getCondition(slug, name ? {name} : {}).toObject();

// The system rebuilds an actor's synthetics each time it prepares it.
export function addToAttacks(actor) {
	if (!actor.synthetics?.ephemeralEffects || !actor.isOfType('creature', 'hazard')) {
		return;
	}
	const targetCondition = async ({test} = {}) => {
		const {attacker, target} = rollTokens.attackTokens(actor, test);
		const visibility = target && visibilityTo(attacker, target);
		return visibility ? conditionSource(visibility) : null;
	};
	const targetOffGuard = async ({test} = {}) => {
		const {attacker, target} = rollTokens.attackTokens(actor, test);
		const visibility = target && visibilityTo(target, attacker);
		return UNSEEN.includes(visibility) ? conditionSource('off-guard', `${conditionLabel('offGuard')} (${conditionLabel(visibility)})`) : null;
	};
	for (const domain of ATTACK_DOMAINS) {
		const synthetics = (actor.synthetics.ephemeralEffects[domain] ??= {target: [], origin: []});
		synthetics.target.push(targetCondition, targetOffGuard);
	}
}

// Vision

// DetectionMode#testVisibility, which every mode of core and the system goes through.
function testVisibility(wrapped, detectionMode, visionSource, mode, config) {
	const {object} = config;
	const observer = visionSource.object?.document;
	if (object?.document?.documentName === 'Token' && observer?.documentName === 'Token') {
		const visibility = visibilityTo(observer, object.document);
		const isSight = detectionMode.type === foundry.canvas.perception.DetectionMode.DETECTION_TYPES.SIGHT;
		if (visibility === 'undetected' || (visibility === 'hidden' && isSight)) {
			return false;
		}
	}
	return wrapped(visionSource, mode, config);
}

function refreshVisionOnChange(item) {
	if (canvas?.ready && relationOf(item)?.kind === 'visibility') {
		canvas.perception.update({refreshVision: true, refreshLighting: true});
	}
}

// A token deleted leaves none behind.
async function deleteRelationsTo(token) {
	if (!game.user.isActiveGM) {
		return;
	}
	const actors = new Set(token.parent.tokens.map(other => other.actor).filter(Boolean));
	for (const actor of actors) {
		for (const effect of relationEffects(actor, token.uuid)) {
			await effect.delete();
		}
	}
}

export function install() {
	patches.add('foundry.canvas.perception.DetectionMode.prototype.testVisibility', testVisibility);
	for (const hook of ['createItem', 'updateItem', 'deleteItem']) {
		Hooks.on(hook, refreshVisionOnChange);
	}
	Hooks.on('deleteToken', deleteRelationsTo);
}
