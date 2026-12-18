import * as patches from '../../foundry/patch.js';
import * as settings from '../../foundry/setting.js';
import * as cones from '../../region/cone.js';
import * as auras from './auras.js';
import * as coverChoice from './cover-choice.js';
import * as coverEffects from './cover-effects.js';
import * as cover from './cover.js';
import * as regions from './regions.js';
import * as relationWindow from './relation-window.js';
import * as relations from './relations.js';
import * as tokens from './tokens.js';
import * as visioner from './visioner.js';

// libWrapper targets: the classes the system configures
const ACTOR_DOCUMENT = 'CONFIG.Actor.documentClass.prototype';
const TOKEN_DOCUMENT = 'CONFIG.Token.documentClass.prototype';
const TOKEN_OBJECT = 'CONFIG.Token.objectClass.prototype';
const REGION_OBJECT = 'CONFIG.Region.objectClass.prototype';
const REGION_LAYER = 'CONFIG.Canvas.layers.regions.layerClass.prototype';

export function install() {
	registerSettings();
	tokens.install();
	// [ hex & square & gridless ] Cover by the rules as written, on hover and in attack rolls
	cover.install();
	coverChoice.install();
	coverEffects.install();
	// [ hex & square & gridless ] Visibility and cover set between two tokens
	relations.install();
	relationWindow.install();
	// PF2e Visioner's own visibility and cover checks, corrected by the raycast
	visioner.install();
	patches.add(`${ACTOR_DOCUMENT}.prepareData`, (wrapped, actor, ...args) => {
		const result = wrapped(...args);
		cover.addToAttacks(actor);
		relations.addToAttacks(actor);
		return result;
	});
	// [ hex & square & gridless ] Token size enforcement, before core records the change as movement
	patches.add(`${TOKEN_DOCUMENT}._preUpdate`, tokens.enforceTokenSize);
	// [ hex & square & gridless ] Dimension enforcement
	patches.add(`${TOKEN_DOCUMENT}.applyActiveEffects`, tokens.enforceEffectDimensions);
	// [ hex & square & gridless ] Custom distance to measurement for 3D support
	patches.add(`${TOKEN_OBJECT}.distanceTo`, tokens.measureTokenDistance);
	// [ hex & square & gridless ] Reach enforcement support
	patches.add(`${TOKEN_OBJECT}._onClickLeft2`, tokens.openTokenWithinReach);
	patches.add('CONFIG.Canvas.doorControlClass.prototype._onMouseDown', tokens.openDoorWithinReach);
	// [ hex ] Tiny token snap points
	patches.add(`${TOKEN_DOCUMENT}.getSnappedPosition`, tokens.snapTinyToken);
	// [ hex & square & gridless ] Chat template snap point
	patches.add(`${REGION_OBJECT}.snappingMode`, regions.templateSnappingMode);
	// [ hex & square & gridless ] Chat template placement
	patches.add(`${REGION_LAYER}.placeRegion`, regions.placeChatTemplate);
	// [ hex & square & gridless ] Region cone and line rotation snapping
	patches.add(`${REGION_LAYER}._onDragLeftMove`, regions.snapTemplateRotation);
	patchAurasOnceFound();
	redrawAurasWhenDefeatChanges();
	redoCoverageWhenBarrierEdgesChange();
	cones.configureSystemConeDefaults({
		placedAngle: PF2E_EFFECT_AREA_CONE_ANGLE,
		angleByGrid: {hex: 90, square: 90, gridless: 90},
		snapDegreesByGrid: {hex: 30, square: 45, gridless: 15}
	});
}

// pf2e gives every cone it places from an effect area this angle, whatever the grid (canvas/helpers.ts shapeDataFromEffectArea)
const PF2E_EFFECT_AREA_CONE_ANGLE = 90;

function patchAurasOnceFound() {
	// The system's aura classes are not exported, so their prototypes are taken from the first token with an aura and
	// wrapped through a path of the module's own (patch.method).
	const patchAuras = foundry.utils.debounce((rendererPrototype, tokenAuraPrototype) => {
		// [ hex & gridless ] Aura highlighting
		patches.method(rendererPrototype, 'AuraRenderer', 'highlight', auras.highlightAura);
		// [ hex & square & gridless ] Aura drawing
		patches.method(rendererPrototype, 'AuraRenderer', 'draw', auras.drawAura);
		// [ hex & square & gridless ] Aura texture position
		patches.method(rendererPrototype, 'AuraRenderer', 'repositionTexture', auras.positionAuraTexture);
		// [ hex & square & gridless ] Aura contain token
		patches.method(tokenAuraPrototype, 'TokenAura', 'containsToken', auras.auraContainsToken);
		// [ hex & square & gridless ] Aura enable
		patches.add('CONFIG.Scene.documentClass.prototype.canHaveAuras', auras.allowAuras);
		patches.defer(auras.redrawTokensWithAuras);
	}, 100);
	const findAurasHook = Hooks.on('refreshToken', token => {
		if (!(token.auras?.size > 0)) {
			return;
		}
		const renderer = token.auras.values().next().value;
		const tokenAura = token.document.auras?.values().next().value;
		if (renderer && tokenAura) {
			patchAuras(Object.getPrototypeOf(renderer), Object.getPrototypeOf(tokenAura));
			Hooks.off('refreshToken', findAurasHook);
		}
	});
}

function redrawAurasWhenDefeatChanges() {
	const refreshAurasIfDefeatDisables = () => {
		if (settings.get('system.f2e.aura.defeated-disable')) {
			auras.redrawAuras();
		}
	};
	for (const hook of ['createActiveEffect', 'deleteActiveEffect']) {
		Hooks.on(hook, effect => {
			if (effect.statuses.has(CONFIG.specialStatusEffects.DEFEATED)) {
				refreshAurasIfDefeatDisables();
			}
		});
	}
	Hooks.on('updateCombatant', (combatant, changes) => {
		if ('defeated' in changes) {
			refreshAurasIfDefeatDisables();
		}
	});
	Hooks.on('updateActor', (actor, changes) => {
		if (foundry.utils.hasProperty(changes, 'system.attributes.hp')) {
			refreshAurasIfDefeatDisables();
		}
	});
}

function redoCoverageWhenBarrierEdgesChange() {
	// Barrier side edges (region/barrier/core-handoff.js) cut a measured area's line of effect as walls do, so they redo its coverage as the
	// system does when a wall changes (WallDocumentPF2e#onEdgeChange).
	Hooks.on('f2eGridEnhancements.barrierEdgesChanged', scene => {
		if (scene !== canvas.scene) {
			return;
		}
		const areas = scene.regions.filter(region => region.isMeasuredArea);
		if (!areas.length) {
			return;
		}
		for (const area of areas) {
			area.clearCoverage?.();
			area.object?.renderFlags.set({refreshGeometry: true});
		}
		if (game.user.isActiveGM) {
			scene.updateTokenRegions();
		}
	});
}

function registerSettings() {
	cover.register();
	settings.register(
		'system.f2e.aura.defeated-disable',
		new foundry.data.fields.BooleanField({
			required: true,
			persisted: true,
			nullable: false,
			initial: true
		})
	);
	settings.listen('system.f2e.aura.defeated-disable', () => auras.redrawAuras());
	settings.register(
		'system.f2e.reach-exception',
		new foundry.data.fields.BooleanField({
			required: true,
			persisted: true,
			nullable: false,
			initial: true
		})
	);
}
