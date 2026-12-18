// PF2e Visioner works out visibility with checks of its own against walls, which leave out this module's barriers, wall
// heights and levels. Where its results come from public methods, the raycast corrects them:
// - Sound: a creature is not heard through barriers that block sound between the two, from the one heard to the one
//   hearing (proximity counts from the one heard). Visioner's own blocks (walls, Silence) stay.
// - Line of sight: what a token sees is what the raycast reaches from its centre to the other's visibility test points. Left
//   to Visioner while the token peeks (round corners or through doors) or sees only within an angle.
// - Lighting reads lights' shapes, whose shadows and lit areas beyond them this module's shapes keep (raycast-polygon.js).
// - Cover (while Automatic Cover is on): between two tokens, this module's (its token marks, set by the GM
//   or calculated); from a point (a template, a position kept from earlier), calculated from there. No line of effect is
//   greater cover, Visioner having no full cover. Visioner's rule elements, Cover regions and peeking still apply over it.

import * as levelDocuments from '../../documents/levels.js';
import * as tokenDocuments from '../../documents/token.js';
import * as logs from '../../foundry/log.js';
import * as patches from '../../foundry/patch.js';
import * as raycast from '../../raycast.js';
import * as cover from './cover.js';

const VISIONER_ID = 'pf2e-visioner';
// libWrapper patches by a path from the global object
const TARGETS_KEY = 'f2eGridEnhancementsVisioner';
const visionerScript = path => import(foundry.utils.getRoute(`modules/${VISIONER_ID}/scripts/${path}`));

function rayOptions(edgeRestrictionType, from, to) {
	const scene = from.parent;
	const activeLevels = levelDocuments.levelConnectedIdentifiers(scene.levels.get(from.level), true);
	if (activeLevels && to.level && !activeLevels.includes(to.level)) {
		activeLevels.push(to.level);
	}
	return {scene, options: {edgeRestrictionType, activeLevels, sources: false, useThreshold: true}};
}

// From the centre of the one heard to that of the one hearing.
function isSoundBlocked(heard, hearing) {
	const {scene, options} = rayOptions('sound', heard, hearing);
	return raycast.firstBlock(scene, tokenDocuments.tokenCenterMiddle(heard), tokenDocuments.tokenCenterMiddle(hearing), options) !== null;
}

function targetPoints(target) {
	const elevation = tokenDocuments.tokenCenterMiddle(target).elevation;
	const points = target.getVisibilityTestPoints?.() ?? [];
	return [tokenDocuments.tokenCenterMiddle(target), ...points.map(point => ({x: point.x, y: point.y, elevation: point.elevation ?? elevation}))];
}

function hasLineOfSight(observer, target) {
	const {scene, options} = rayOptions('sight', observer, target);
	const origin = tokenDocuments.tokenCenterMiddle(observer);
	return raycast.isAnyUnblocked(
		scene,
		targetPoints(target).map(point => [origin, point]),
		options
	);
}

const isTokenPair = (observer, target) => !!observer?.document && !!target?.document && observer.document !== target.document && observer.document.parent === target.document.parent;

const VISIONER_COVER = {lesser: 'lesser', standard: 'standard', greater: 'greater', 'no-line-of-effect': 'greater'};
// Visioner's attacker for cover from a point
const POINT_ATTACKER_ID = 'template-origin';

async function patchCoverDetector() {
	const {CoverDetector} = await visionerScript('cover/auto-cover/CoverDetector.js');
	globalThis[TARGETS_KEY].CoverDetector = CoverDetector;
	patches.add(`${TARGETS_KEY}.CoverDetector.prototype._detectBetweenTokensCore`, (wrapped, detector, attacker, target, options = {}, ...args) => {
		const targetDocument = target?.document;
		if (!cover.isEnabled() || targetDocument?.documentName !== 'Token' || attacker?.id === target.id) {
			return wrapped(attacker, target, options, ...args);
		}
		const ruleElementCover = detector._checkRuleElementCover?.(attacker, target, options);
		if (ruleElementCover) {
			return ruleElementCover;
		}
		let level;
		if (attacker?.document?.documentName === 'Token') {
			level = cover.coverBetween(attacker.document, targetDocument);
		} else if (attacker?.id === POINT_ATTACKER_ID) {
			const {x, y} = attacker.getCenterPoint();
			level = cover.coverFromPoint(targetDocument.level, {x, y, elevation: tokenDocuments.tokenCenterMiddle(targetDocument).elevation}, targetDocument);
		} else {
			return wrapped(attacker, target, options, ...args);
		}
		const regionPoint = token => ({...token.center, elevation: token.document?.elevation ?? 0});
		const regionOrigin = attacker.document?.documentName === 'Token' ? regionPoint(attacker) : {...attacker.getCenterPoint(), elevation: targetDocument.elevation};
		return detector._applyRegionCover(regionOrigin, regionPoint(target), VISIONER_COVER[level] ?? 'none');
	});
}

async function patchVisionAnalyzer() {
	const [{VisionAnalyzer}, {peekRegistry}] = await Promise.all([visionerScript('visibility/auto-visibility/VisionAnalyzer.js'), visionerScript('services/Peek/PeekRegistry.js')]);
	globalThis[TARGETS_KEY] = {VisionAnalyzer};
	const prototypePath = `${TARGETS_KEY}.VisionAnalyzer.prototype`;
	patches.add(`${prototypePath}.isSoundBlocked`, (wrapped, _analyzer, observer, target, ...args) => {
		const result = wrapped(observer, target, ...args);
		return result || (isTokenPair(observer, target) && isSoundBlocked(target.document, observer.document));
	});
	patches.add(`${prototypePath}.hasLineOfSight`, (wrapped, _analyzer, observer, target, ...args) => {
		const result = wrapped(observer, target, ...args);
		// undefined: Visioner's line of sight is turned off
		if (typeof result !== 'boolean' || !isTokenPair(observer, target) || peekRegistry?.get(observer.document.id)?.origin) {
			return result;
		}
		const angle = observer.document.sight?.angle ?? 360;
		const seen = hasLineOfSight(observer.document, target.document);
		// within an angle Visioner's own may be right to see nothing
		return angle < 360 ? result && seen : seen;
	});
}

export function install() {
	Hooks.once('ready', () => {
		if (!game.modules.get(VISIONER_ID)?.active) {
			return;
		}
		patchVisionAnalyzer()
			.then(patchCoverDetector)
			.catch(error => logs.warn("PF2e Visioner's checks could not be patched", error));
	});
}
