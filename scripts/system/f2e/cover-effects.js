// The cover worked out between creatures, kept as token marks: an effect on each observer for every other creature with cover
// from it, like cover the GM sets (relations.js). Rolls and the rest read the marks and do not work cover out again.
// - The active GM's client keeps those of the scene it views, shortly after anything that changes cover does. It works them out
//   a slice at a time, starting over when something changes meanwhile, and writes only the differences. Other scenes are left as
//   they are, as the system turns off a mark made for an actor without a token on the scene viewed.
// - None for no cover, of tokens hidden by the GM or dead, or where the GM set the cover.
// - One whose token is out of the observer's sight (behind a wall or barrier blocking it), or undetected, is unidentified, so a
//   player's sheet does not name it. Light and the range of senses are not considered.

import * as levelDocuments from '../../documents/levels.js';
import * as tokenDocuments from '../../documents/token.js';
import * as raycast from '../../raycast.js';
import * as cover from './cover.js';
import * as relations from './relations.js';

const COVER_SETTINGS_PREFIX = 'f2e-grid-enhancements.system.f2e.cover.';
const DELAY = 100;
const SLICE = 8;
const TOKEN_CHANGES = ['x', 'y', 'elevation', 'level', 'width', 'height', 'depth', 'shape', 'hidden', 'name', 'actorId'];
const COVER_CONDITIONS = ['prone', 'dead', 'unconscious'];

// hazards attack, but have no cover
const isObserver = token => !!token.actor?.isOfType('creature', 'hazard') && !token.actor.isDead;
// an effect would tell players of a token hidden from them
const isCoverable = token => !token.hidden && !!token.actor?.isOfType('creature') && !token.actor.isDead;

function isOutOfSight(observer, token) {
	const scene = observer.parent;
	const activeLevels = levelDocuments.levelConnectedIdentifiers(scene.levels.get(observer.level), true);
	const ray = [tokenDocuments.tokenCenterMiddle(observer), tokenDocuments.tokenCenterMiddle(token)];
	return raycast.firstBlocks(scene, [ray], {edgeRestrictionType: 'sight', activeLevels, sources: false})[0] !== null;
}

// What an observer's actor should have, by the other token's UUID.
function* wantedEffects(scene) {
	const creatures = scene.tokens.filter(isCoverable);
	const actorsDone = new Set();
	for (const observer of scene.tokens.filter(isObserver)) {
		// tokens sharing an actor share its effects: the first one's
		if (actorsDone.has(observer.actor)) {
			continue;
		}
		actorsDone.add(observer.actor);
		for (const token of creatures) {
			if (token.actor === observer.actor || relations.coverSet(observer, token)) {
				continue;
			}
			const level = cover.calculateCover(observer, token);
			const mark = level === cover.NO_LINE_OF_EFFECT ? 'full' : level;
			if (mark === 'full' || mark in cover.BONUS_BY_LEVEL) {
				const isUnidentified = relations.visibilityTo(observer, token) === 'undetected' || isOutOfSight(observer, token);
				yield {actor: observer.actor, token, data: relations.calculatedCoverData(token, mark, isUnidentified)};
			} else {
				yield null;
			}
		}
	}
}

const isSame = (effect, data) =>
	effect._source.name === data.name &&
	effect._source.system.unidentified === data.system.unidentified &&
	effect._source.system.rules[0]?.slug === data.system.rules[0].slug &&
	!effect._source.system.rules[0].ignored;

async function write(actor, wanted) {
	const creates = [];
	const updates = [];
	const kept = new Set();
	const existing = actor.itemTypes.effect.filter(relations.isCalculatedCover);
	for (const [uuid, data] of wanted) {
		const effect = existing.find(other => relations.relationOf(other).token === uuid);
		if (!effect) {
			creates.push(data);
			continue;
		}
		kept.add(effect);
		if (!isSame(effect, data)) {
			updates.push({_id: effect.id, name: data.name, 'system.unidentified': data.system.unidentified, 'system.rules': data.system.rules});
		}
	}
	const deletes = existing.filter(effect => !kept.has(effect)).map(effect => effect.id);
	if (deletes.length) {
		await actor.deleteEmbeddedDocuments('Item', deletes);
	}
	if (updates.length) {
		await actor.updateEmbeddedDocuments('Item', updates);
	}
	if (creates.length) {
		await actor.createEmbeddedDocuments('Item', creates);
	}
}

// Counts changes, so work on what was before one stops.
let changeCount = 0;
let writing = Promise.resolve();

async function keep() {
	const scene = canvas.scene;
	if (!canvas.ready || !scene || !game.user.isActiveGM) {
		return;
	}
	const change = changeCount;
	const wantedByActor = new Map(scene.tokens.filter(token => token.actor?.isOfType('creature', 'hazard')).map(token => [token.actor, new Map()]));
	if (cover.isEnabled()) {
		let sliceStart = performance.now();
		for (const wanted of wantedEffects(scene)) {
			if (wanted) {
				wantedByActor.get(wanted.actor).set(wanted.token.uuid, wanted.data);
			}
			if (performance.now() - sliceStart > SLICE) {
				await new Promise(resolve => {
					setTimeout(resolve);
				});
				if (change !== changeCount) {
					return;
				}
				sliceStart = performance.now();
			}
		}
	}
	writing = writing.then(async () => {
		for (const [actor, wanted] of wantedByActor) {
			if (change !== changeCount) {
				return;
			}
			await write(actor, wanted);
		}
	});
	await writing.catch(error => {
		writing = Promise.resolve();
		throw error;
	});
}

const keepSoon = foundry.utils.debounce(keep, DELAY);
function onChange() {
	changeCount++;
	keepSoon();
}

const onSceneChange = document => {
	const scene = document.documentName === 'RegionBehavior' ? document.parent?.parent : document.parent;
	if (scene === canvas.scene) {
		onChange();
	}
};

function onItemChange(item) {
	const relation = relations.relationOf(item);
	if (relation ? !relation.calculated : cover.isTakeCover(item) || (item.type === 'condition' && COVER_CONDITIONS.includes(item.slug))) {
		onChange();
	}
}

export function install() {
	Hooks.on('canvasReady', onChange);
	for (const documentName of ['Wall', 'Region', 'RegionBehavior']) {
		for (const action of ['create', 'update', 'delete']) {
			Hooks.on(`${action}${documentName}`, onSceneChange);
		}
	}
	Hooks.on('createToken', onSceneChange);
	Hooks.on('deleteToken', onSceneChange);
	Hooks.on('updateToken', (token, changes) => TOKEN_CHANGES.some(key => key in changes) && onSceneChange(token));
	Hooks.on('updateActor', (_actor, changes) => (foundry.utils.hasProperty(changes, 'system.attributes.hp') || foundry.utils.hasProperty(changes, 'system.traits.size')) && onChange());
	for (const hook of ['createItem', 'updateItem', 'deleteItem']) {
		Hooks.on(hook, onItemChange);
	}
	for (const hook of ['createSetting', 'updateSetting']) {
		Hooks.on(hook, setting => setting.key.startsWith(COVER_SETTINGS_PREFIX) && onChange());
	}
}
