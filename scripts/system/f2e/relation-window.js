// The window a token's HUD opens for the GM: for each other creature in the scene, how it sees the token and the cover the
// token has from it, and the same the other way (relations.js). A row at the top sets all of them.

import * as tokenDocuments from '../../documents/token.js';
import * as relations from './relations.js';

const localize = (key, data) => game.i18n.format(`f2e-grid-enhancements.general.relation.${key}`, data);
const isRelated = token => !!token.actor?.isOfType('creature', 'hazard');

// Both ways between the window's token and another: who observes, and who is observed.
const DIRECTIONS = {
	toOther: (token, other) => [other, token],
	fromOther: (token, other) => [token, other]
};
// no choice shared by all rows
const MIXED = 'mixed';

function element(tag, properties = {}, children = []) {
	const created = Object.assign(document.createElement(tag), properties);
	created.append(...children);
	return created;
}

export class RelationWindow extends foundry.applications.api.ApplicationV2 {
	static DEFAULT_OPTIONS = {
		classes: ['f2e-relations', 'standard-form'],
		window: {icon: 'fa-solid fa-user-secret', resizable: true, contentClasses: ['standard-form']},
		position: {width: 760, height: 'auto'}
	};

	constructor({token, ...options}) {
		super({...options, id: `f2e-relations-${token.id}`});
		this.token = token;
	}

	// changes are made one after another, as tokens may share an actor
	#pending = Promise.resolve();

	get title() {
		return `${localize('title')}: ${this.token.name}`;
	}

	// opponents first, then by name
	#others() {
		const isOpponent = other => !!other.actor.alliance && !!this.token.actor?.alliance && other.actor.alliance !== this.token.actor.alliance;
		return this.token.parent.tokens
			.filter(other => other !== this.token && isRelated(other))
			.sort((first, second) => isOpponent(second) - isOpponent(first) || first.name.localeCompare(second.name, game.i18n.lang));
	}

	#set(others, direction, kind, choice) {
		this.#pending = this.#pending
			.then(async () => {
				for (const other of others) {
					await relations.set(...DIRECTIONS[direction](this.token, other), kind, choice);
				}
			})
			.catch(error => ui.notifications.error(error))
			.finally(() => this.render());
	}

	#select(others, direction, kind, label) {
		const choices = new Set(others.map(other => relations.choiceSet(kind, ...DIRECTIONS[direction](this.token, other)) ?? ''));
		const value = choices.size === 1 ? choices.values().next().value : MIXED;
		const options = ['', ...relations.CHOICES[kind]].map(choice => new Option(choice ? relations.choiceLabel(kind, choice) : localize(`${kind}-unset`), choice, false, choice === value));
		if (value === MIXED) {
			const mixed = new Option('—', MIXED, false, true);
			mixed.disabled = true;
			options.unshift(mixed);
		}
		const select = element('select', {ariaLabel: label}, options);
		select.addEventListener('change', () => this.#set(others, direction, kind, select.value || null));
		return select;
	}

	#row(name, others, image) {
		const heading = element('th', {scope: 'row'}, [...(image ? [element('img', {src: image, alt: '', width: 28, height: 28})] : []), name]);
		heading.style.textAlign = 'start';
		const cells = Object.keys(DIRECTIONS).flatMap(direction =>
			Object.keys(relations.CHOICES).map(kind => element('td', {}, [this.#select(others, direction, kind, `${name}: ${localize(`${direction}-${kind}`, {token: this.token.name})}`)]))
		);
		return element('tr', {}, [heading, ...cells]);
	}

	async _renderHTML() {
		const others = this.#others();
		if (!others.length) {
			return element('p', {className: 'hint', textContent: localize('no-others')});
		}
		const headings = Object.keys(DIRECTIONS).flatMap(direction =>
			Object.keys(relations.CHOICES).map(kind => element('th', {scope: 'col', textContent: localize(`${direction}-${kind}`, {token: this.token.name})}))
		);
		const rows = others.map(other => this.#row(other.name, [other], other.texture.src));
		if (others.length > 1) {
			rows.unshift(this.#row(localize('all'), others));
		}
		return element('table', {}, [element('thead', {}, [element('tr', {}, [element('th'), ...headings])]), element('tbody', {}, rows)]);
	}

	_replaceHTML(result, content) {
		content.replaceChildren(result);
	}
}

const openWindows = () => [...foundry.applications.instances.values()].filter(app => app instanceof RelationWindow);

const renderOpen = foundry.utils.debounce(() => {
	for (const app of openWindows()) {
		app.render();
	}
}, 100);

function addButton(hud, hudElement) {
	const token = tokenDocuments.asTokenDocument(hud.object);
	if (!game.user.isGM || !token || !isRelated(token)) {
		return;
	}
	const button = element('button', {type: 'button', className: 'control-icon', ariaLabel: localize('title'), innerHTML: '<i class="fa-solid fa-user-secret" inert></i>'});
	button.dataset.tooltip = '';
	button.addEventListener('click', () => {
		const open = foundry.applications.instances.get(`f2e-relations-${token.id}`);
		(open ?? new RelationWindow({token})).render({force: true});
	});
	hudElement.querySelector('.col.right')?.append(button);
}

export function install() {
	Hooks.on('renderTokenHUD', addButton);
	for (const hook of ['createItem', 'updateItem', 'deleteItem']) {
		Hooks.on(hook, item => relations.isRelation(item) && !relations.isCalculatedCover(item) && renderOpen());
	}
	for (const hook of ['createToken', 'updateToken']) {
		Hooks.on(hook, renderOpen);
	}
	Hooks.on('deleteToken', token => {
		foundry.applications.instances.get(`f2e-relations-${token.id}`)?.close();
		renderOpen();
	});
}
