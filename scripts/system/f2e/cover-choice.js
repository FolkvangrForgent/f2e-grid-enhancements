// Target Cover in the window of an attack roll: the cover worked out for the target (cover.js), which the one rolling can change
// for that roll. The system works out the degree of success after the window closes, from the DC in the roll's context, so a
// change is made there: the automatic cover's bonus in the target's AC is swapped for the one chosen, under the system's own
// stacking rules. An effect of the target's own (Take Cover, the system's Cover) stays.
//
// Full cover (no line of effect) is a miss, whatever is rolled, as an AC of infinity would be: an adjustment of the degree of
// success, as a message saves Infinity as null, which a reroll would take for an AC of 0.
//
// Checks cover helps the one rolling (cover-checks.js: Reflex saves against areas, Hide and Sneak) have the same choice, as
// Cover: its bonus is a modifier of the check.
//
// The cover worked out and the one chosen are kept in the roll's context, which the system saves with the message and its
// rerolls; the message shows the cover when it was changed, and when it is full, as that decides the roll.

import * as constants from '../../constants.js';
import * as patches from '../../foundry/patch.js';
import * as coverChecks from './cover-checks.js';
import * as cover from './cover.js';
import * as relations from './relations.js';
import * as rollTokens from './roll-tokens.js';

const CHOICES = ['none', 'lesser', 'standard', 'greater', 'full'];
const CHECK_CHOICES = ['none', 'standard', 'greater'];
const MODIFIER_SLUG = 'f2e-automatic-cover';
const ATTACK_TYPES = ['attack-roll', 'spell-attack-roll'];
const ARMOR_CLASS_SLUGS = ['ac', 'armor'];

const titleOf = state => game.i18n.localize(`f2e-grid-enhancements.general.cover.${state.isOwnCover ? 'title' : 'target'}`);
const choiceLabel = choice => (choice in cover.BONUS_BY_LEVEL ? cover.systemLevelLabel(choice) : game.i18n.localize(`f2e-grid-enhancements.general.cover.choice.${choice}`));
const signedBonus = choice => (choice === 'full' ? '+∞' : `+${cover.BONUS_BY_LEVEL[choice] ?? 0}`);

function choiceOf(level) {
	if (level === cover.NO_LINE_OF_EFFECT) {
		return 'full';
	}
	return level in cover.BONUS_BY_LEVEL ? level : 'none';
}

// The cover worked out for an attack against a creature's AC, or null for any other roll.
function calculatedChoice(context) {
	const {origin, target, dc} = context;
	if (!cover.isEnabled() || context.isReroll || !origin?.self || !origin.actor?.isOfType('creature') || !target?.token) {
		return null;
	}
	if (!ATTACK_TYPES.includes(context.type) || !ARMOR_CLASS_SLUGS.includes(dc?.slug) || !dc.statistic?.modifiers) {
		return null;
	}
	// the same token the cover in the AC was worked out from
	const attacker = rollTokens.attackerToken(origin.token?.actor ?? origin.actor);
	return attacker ? choiceOf(cover.coverBetween(attacker, target.token)) : null;
}

const isAutomaticCover = modifier => modifier.slug === MODIFIER_SLUG || cover.isAutomaticCoverItem(modifier.rule?.item);

// On copies, as the statistic may be the target's own.
function replaceCoverBonus(context, choice) {
	const {dc} = context;
	const statistic = Object.create(dc.statistic);
	const modifiers = statistic.modifiers.filter(modifier => !isAutomaticCover(modifier)).map(modifier => modifier.clone());
	if (choice in cover.BONUS_BY_LEVEL) {
		modifiers.push(new game.pf2e.Modifier({slug: MODIFIER_SLUG, label: cover.levelLabel(choice), modifier: cover.BONUS_BY_LEVEL[choice], type: 'circumstance'}));
	}
	// made by the system's class, which marks the ones that stacking leaves out
	statistic.modifiers = new game.pf2e.StatisticModifier('', modifiers, statistic.options).modifiers;
	// a difference, as the DC may have been changed apart from its statistic
	context.dc = {...dc, statistic, value: dc.value + statistic.value - dc.statistic.value};
}

function replaceCoverOptions(options, previous, choice) {
	if (!options) {
		return;
	}
	if (previous in cover.BONUS_BY_LEVEL) {
		options.delete(`target:cover-level:${previous}`);
		options.delete(`target:cover-bonus:${cover.BONUS_BY_LEVEL[previous]}`);
	}
	if (choice in cover.BONUS_BY_LEVEL) {
		options.add(`target:cover-level:${choice}`);
		options.add(`target:cover-bonus:${cover.BONUS_BY_LEVEL[choice]}`);
	}
}

function setFullCover(context, isFull) {
	const adjustments = (context.dosAdjustments ?? []).filter(adjustment => adjustment.slug !== MODIFIER_SLUG);
	if (isFull) {
		// last, as the system keeps the last adjustment of each outcome, and reads the one for all of them first
		adjustments.push({slug: MODIFIER_SLUG, adjustments: {all: {label: cover.levelLabel('full'), amount: 'failure'}}});
	}
	context.dosAdjustments = adjustments;
}

// Stacks as the system stacks modifiers, so Take Cover's bonus is not added to it.
function setCheckBonus(check, choice) {
	check.delete(MODIFIER_SLUG);
	if (choice in cover.BONUS_BY_LEVEL) {
		check.push(new game.pf2e.Modifier({slug: MODIFIER_SLUG, label: cover.levelLabel(choice), modifier: cover.BONUS_BY_LEVEL[choice], type: 'circumstance'}));
	}
}

function choose({context, check}, choice) {
	const state = context[constants.MODULE_ID];
	if (choice === state.cover) {
		return;
	}
	if (state.isOwnCover) {
		setCheckBonus(check, choice);
	} else {
		replaceCoverBonus(context, choice);
		replaceCoverOptions(context.options, state.cover, choice);
		setFullCover(context, choice === 'full');
	}
	state.cover = choice;
}

// How the target of an attack is set to be seen by the attacker (relations.js), for the flat check it needs.
function targetVisibility(context) {
	const {origin, target} = context;
	if (context.isReroll || !ATTACK_TYPES.includes(context.type) || !origin?.self || !target?.token) {
		return null;
	}
	return relations.visibilityTo(rollTokens.attackerToken(origin.token?.actor ?? origin.actor), target.token);
}

// Before the window opens, or the roll when it is skipped.
function prepareCoverChoice(wrapped, _Check, check, context, ...args) {
	const visibility = context ? targetVisibility(context) : null;
	if (visibility) {
		context[constants.MODULE_ID] = {visibility};
	}
	const calculated = context ? calculatedChoice(context) : null;
	if (calculated) {
		context[constants.MODULE_ID] = {...context[constants.MODULE_ID], calculatedCover: calculated, cover: calculated};
		setFullCover(context, calculated === 'full');
		return wrapped(check, context, ...args);
	}
	const ownCover = context && check ? coverChecks.calculatedCover(context) : null;
	if (ownCover) {
		context[constants.MODULE_ID] = {calculatedCover: ownCover, cover: ownCover, isOwnCover: true};
		setCheckBonus(check, ownCover);
	}
	return wrapped(check, context, ...args);
}

function visibilityLine(state) {
	const line = document.createElement('div');
	line.className = 'f2e-target-visibility';
	line.textContent = relations.flatCheckLabel(state.visibility);
	return line;
}

// The system renders the window again at each change in it, so this runs again with the cover chosen so far.
function addCoverSelect(dialog, html) {
	const element = html instanceof HTMLElement ? html : html[0];
	const state = dialog.context?.[constants.MODULE_ID];
	const panel = element?.querySelector('.roll-mode-panel');
	if (state?.visibility) {
		element?.querySelector('.roll-mode-panel')?.before(visibilityLine(state));
	}
	if (!state?.cover || !panel) {
		return;
	}
	const id = `${dialog.id}-f2e-cover`;
	const label = document.createElement('label');
	label.htmlFor = id;
	label.textContent = titleOf(state);
	const select = document.createElement('select');
	select.id = id;
	for (const choice of state.isOwnCover ? CHECK_CHOICES : CHOICES) {
		const text = `${choiceLabel(choice)} ${signedBonus(choice)}`;
		const isCalculated = choice === state.calculatedCover;
		select.add(new Option(isCalculated ? game.i18n.format('f2e-grid-enhancements.general.cover.calculated', {cover: text}) : text, choice, false, choice === state.cover));
	}
	select.addEventListener('change', () => {
		choose(dialog, select.value);
		if (state.isOwnCover) {
			// its modifiers and total changed
			dialog.render();
		}
	});
	const fields = document.createElement('div');
	fields.className = 'form-fields';
	fields.append(select);
	const group = document.createElement('div');
	group.className = 'form-group roll-mode';
	group.append(label, fields);
	panel.prepend(group);
	dialog.setPosition({height: 'auto'});
}

function showCoverInMessage(message, element) {
	const state = message.flags[game.system.id]?.context?.[constants.MODULE_ID];
	if (!state || !message.isContentVisible) {
		return;
	}
	const addLine = line => {
		const result = element.querySelector('.target-dc-result');
		if (result) {
			result.after(line);
		} else {
			element.querySelector('.flavor-text')?.append(line);
		}
	};
	if (state.visibility) {
		addLine(visibilityLine(state));
	}
	const isChanged = state.cover !== state.calculatedCover;
	if (!isChanged && state.cover !== 'full') {
		return;
	}
	const line = document.createElement('div');
	line.className = 'f2e-target-cover';
	const strong = document.createElement('strong');
	strong.textContent = `${titleOf(state)}: `;
	const shown = choice => `${choiceLabel(choice)} ${signedBonus(choice)}`;
	line.append(strong, isChanged ? game.i18n.format('f2e-grid-enhancements.general.cover.changed', {from: shown(state.calculatedCover), to: shown(state.cover)}) : shown(state.cover));
	addLine(line);
}

export function install() {
	patches.add('game.pf2e.Check.roll', prepareCoverChoice);
	Hooks.on('renderCheckModifiersDialog', addCoverSelect);
	Hooks.on('renderChatMessageHTML', showCoverInMessage);
}
