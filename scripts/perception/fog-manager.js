// The fog manager, a subclass of the one set when the world is set up. It adds to core's:
// - Fog of levels other than the viewed one. Core's fog manager draws and saves only the viewed level's. What a token sees of a
//   level it is entering (fog-levels.js), or of the tops of surfaces on a level above (overhead-tops.js), is gathered in a texture here, and saved to that level's exploration as core saves
//   its own: a moment after the last change, and before the view leaves. So it is there when the level is next loaded.
// - The under-surface memory (surface-memory.js), saved and reset with the fog.

import * as logs from '../foundry/log.js';
import * as clippers from '../geometry/clipper.js';
import * as surfaceMemory from './surface-memory.js';
import * as visibilityGroup from './visibility-group.js';

// Core's, of its own saves.
const SAVE_DELAY_MILLISECONDS = 2000;

/**
 * @typedef {object} UnviewedFog  What tokens saw of a level other than the viewed one.
 * @property {string} sceneId
 * @property {string} levelId
 * @property {PIXI.RenderTexture} texture
 * @property {boolean} isUnsaved
 */

// The current user's exploration of the level, or null. FogExploration.load only loads the viewed level's.
async function explorationOf({sceneId, levelId}) {
	const explorations = game.collections.get('FogExploration');
	const idOf = document => document?.id ?? document;
	const isOfLevel = exploration => idOf(exploration.user) === game.user.id && idOf(exploration.scene) === sceneId && exploration.level === levelId;
	const cached = explorations.find(isOfLevel);
	if (cached) {
		return cached;
	}
	const documentClass = foundry.utils.getDocumentClass('FogExploration');
	const found = await documentClass.database.get(documentClass, {query: {scene: sceneId, level: levelId, user: game.user.id}});
	// the newest, as core takes it
	const exploration = found.filter(isOfLevel).sort((first, second) => (second.timestamp ?? 0) - (first.timestamp ?? 0))[0];
	if (!exploration) {
		return null;
	}
	// updates from the server only reach documents in the collection
	explorations.set(exploration.id, exploration);
	return exploration;
}

// Throws if the image cannot be read, so it is not saved over.
async function drawExplored(exploration, target) {
	const explored = exploration.getTexture();
	if (!explored) {
		return;
	}
	const {baseTexture} = explored;
	const mesh = new foundry.canvas.containers.SpriteMesh(explored);
	try {
		if (!baseTexture.valid) {
			await new Promise((resolve, reject) => {
				baseTexture.once('loaded', resolve);
				baseTexture.once('error', (_texture, error) => reject(error ?? new Error('The explored image could not be read')));
			});
		}
		mesh.blendMode = PIXI.BLEND_MODES.MAX_COLOR;
		mesh.width = target.width;
		mesh.height = target.height;
		canvas.app.renderer.render(mesh, {renderTexture: target, clear: false});
	} finally {
		mesh.destroy();
		explored.destroy(true);
	}
}

function fogManagerClass(Base) {
	return class F2eFogManager extends Base {
		/** @type {Map<string, UnviewedFog>} */
		#unviewedFogs = new Map();

		// its own, as core's skips an image that is the same as the last it extracted, whichever level that was of
		#unviewedExtractor = null;

		#unviewedQueue = new foundry.utils.Semaphore();

		#saveUnviewedSoon = foundry.utils.debounce(() => this.#saveUnviewed(), SAVE_DELAY_MILLISECONDS);

		commit() {
			const pass = visibilityGroup.fogPassDrawn();
			if (!pass) {
				return super.commit();
			}
			const commitTo = levelId => (levelId && levelId !== canvas.level.id ? this.#commitUnviewed(levelId) : super.commit());
			if (!pass.cut) {
				return commitTo(pass.levelId);
			}
			visibilityGroup.withErased(pass.cut.paths, () => commitTo(pass.levelId));
			const {x, y, width, height} = canvas.dimensions.rect;
			const everywhere = [[x, y, x + width, y, x + width, y + height, x, y + height]];
			for (const {levelId, paths} of pass.cut.tops) {
				visibilityGroup.withErased(clippers.difference(everywhere, paths), () => commitTo(levelId));
			}
		}

		// Before the view leaves the scene or level.
		async clear() {
			this.#saveUnviewedSoon.cancel();
			await Promise.all([super.clear(), this.#saveUnviewed()]);
			this.#forgetUnviewed();
		}

		async _handleReset() {
			this.#forgetUnviewed();
			surfaceMemory.forget();
			return super._handleReset();
		}

		_prepareFogUpdateData(base64Image) {
			return surfaceMemory.withMemory(this.exploration, super._prepareFogUpdateData(base64Image));
		}

		destroy() {
			this.#forgetUnviewed();
			this.#unviewedExtractor?.destroy();
			this.#unviewedExtractor = null;
			super.destroy();
		}

		// As core's commit draws the viewed level's.
		#commitUnviewed(levelId) {
			let fog = this.#unviewedFogs.get(levelId);
			if (!fog) {
				const texture = canvas.constructor.getRenderTexture({clearColor: [0, 0, 0, 1], textureConfiguration: this.textureConfiguration});
				fog = {sceneId: canvas.scene.id, levelId, texture, isUnsaved: false};
				this.#unviewedFogs.set(levelId, fog);
			}
			const {visibility} = canvas;
			const {vision} = visibility;
			const previews = [vision.light.preview, vision.light.mask.preview, vision.sight.preview];
			vision.containmentFilter.enabled = visibility.needsContainment;
			for (const preview of previews) {
				preview.visible = false;
			}
			try {
				const transform = new PIXI.Matrix(1, 0, 0, 1, -this.sprite.x, -this.sprite.y);
				canvas.app.renderer.render(vision, {renderTexture: fog.texture, clear: false, transform});
			} finally {
				for (const preview of previews) {
					preview.visible = true;
				}
				vision.containmentFilter.enabled = false;
			}
			fog.isUnsaved = true;
			this.#saveUnviewedSoon();
		}

		// One save at a time, so none starts from an exploration another is about to change. Never rejects.
		#saveUnviewed() {
			return this.#unviewedQueue.add(async () => {
				for (const fog of this.#unviewedFogs.values()) {
					if (!fog.isUnsaved) {
						continue;
					}
					fog.isUnsaved = false;
					try {
						await this.#saveUnviewedFog(fog);
					} catch (error) {
						fog.isUnsaved = true;
						logs.warn('Could not save the fog exploration of another level', error);
					}
				}
			});
		}

		async #saveUnviewedFog(fog) {
			const {sceneId, levelId, texture} = fog;
			// not once the fog was reset
			const isCurrent = () => this.#unviewedFogs.get(levelId) === fog && !!game.scenes.get(sceneId)?.levels.has(levelId);
			const exploration = await explorationOf(fog);
			if (!isCurrent()) {
				return;
			}
			if (exploration) {
				await drawExplored(exploration, texture);
			}
			this.#unviewedExtractor ??= new foundry.canvas.TextureExtractor(canvas.app.renderer, {
				callerName: 'F2eFogExtractor',
				format: this.textureConfiguration?.format ?? PIXI.FORMATS.RED
			});
			const explored = await this.#unviewedExtractor.extract({
				texture,
				compression: foundry.canvas.TextureExtractor.COMPRESSION_MODES.BASE64,
				...this._getBase64ExtractionConfiguration()
			});
			if (!explored || !isCurrent()) {
				return;
			}
			const data = {explored, timestamp: Date.now()};
			if (exploration) {
				await exploration.update(data, {loadFog: false});
			} else {
				const created = this._createExplorationDocument({scene: sceneId, level: levelId, ...data});
				await created.constructor.create(created.toJSON(), {loadFog: false});
			}
		}

		// The textures go once no save is reading them.
		#forgetUnviewed() {
			this.#saveUnviewedSoon.cancel();
			const textures = [...this.#unviewedFogs.values()].map(fog => fog.texture);
			this.#unviewedFogs.clear();
			if (textures.length) {
				this.#unviewedQueue.add(() => {
					for (const texture of textures) {
						texture.destroy(true);
					}
				});
			}
		}
	};
}

export function install() {
	// after the system's init, so a class it set is the base
	Hooks.once('setup', () => {
		CONFIG.Canvas.fogManager = fogManagerClass(CONFIG.Canvas.fogManager);
	});
}
