// The light, darkness, vision and sound source classes (CONFIG.Canvas.*SourceClass), subclassed from whatever the system set,
// so that in 3D mode:
//
// - No light or darkness source makes edges (requiresEdges): the source volumes (documents/source-volumes.js) cut the others
//   in 3D instead, so core's edges, and the re-initialization of every source core asks for whenever a source with edges
//   changes (AmbientLight#initializeLightSource, Token#initializeLightSource), are not needed. A darkness or priority light
//   whose reach changes has the sources around it made again instead (cuttingReach).
// - Points are tested by the raycast (testPoint), with wall elevations, levels and region barriers, whenever the WebAssembly is
//   loaded.
// - A source made again with nothing changed that its shape depends on keeps its shape (_couldShapesChange,
//   shape-validity.js), so core's requests to initialize every source cost little.
// - A sound source's shape is a plain circle (sound.js).
// - A light with the Grid Spaces option lights whole grid spaces, by grid distance (grid-spaces.js).
// - A light's bright and dim radii, falloff and animation measure distance in 3D, to the floor it lights (light-shaders.js).
// - Shapes, with their holes and islands, are meshed in the crate (visualizer/mesh.js) rather than by core's PolygonMesher,
//   whenever the WebAssembly is loaded.

import * as loaders from '../crate/loader.js';
import * as sync from '../sync/index.js';
import * as gridSpaces from './grid-spaces.js';
import * as light from './light.js';
import * as lightShaders from './light-shaders.js';
import * as mode from './mode.js';
import * as shapeValidity from './shape-validity.js';
import * as sound from './sound.js';
import * as mesh from './visualizer/mesh.js';

// A darkness or priority light while it is active, cutting the sources around it by its volume: where it reaches (its range)
// and what decides that. Null for any other source.
function cuttingReach(source) {
	const cuts = source.constructor.sourceType === 'darkness' || (source.constructor.sourceType === 'light' && source.data.priority > 0);
	if (!cuts || !source.active) {
		return null;
	}
	const {x, y, elevation, rotation, angle, priority, walls, level} = source.data;
	const radius = source.radius;
	return {
		signature: JSON.stringify([x, y, elevation, radius, rotation, angle, priority, walls, level]),
		rectangle: Number.isFinite(radius) ? new PIXI.Rectangle(x - radius, y - radius, 2 * radius, 2 * radius) : null
	};
}

// What every subclass shares: shapes kept while nothing they depend on changed, new data recorded for the caches, and a
// cutting source's change of reach passed on, whether made again, added (core adds a placeable's source after making it) or
// removed.
const SourceMixin = Base =>
	class extends Base {
		initialize(data = {}, options = {}) {
			// recorded as made before its change of reach is passed on, which can need it made again
			const result = this.#passingOnChangeOfReach(() => {
				const madeBefore = this.updateId;
				const initialized = super.initialize(data, options);
				// a new mesh for the shape it kept is set by configuring it again, as core does after making a shape; one made
				// anew is meshed anew
				const isGeometryChanged = shapeValidity.takeGeometryChange(this);
				if (this.updateId !== madeBefore) {
					shapeValidity.recordShapeMade(this);
				} else if (isGeometryChanged && this.attached && !this.data.disabled) {
					this._configure({});
				}
				return initialized;
			});
			if (!foundry.utils.isEmpty(data)) {
				sync.recordSourceInitialization(this);
			}
			return result;
		}

		add() {
			return this.#passingOnChangeOfReach(() => super.add());
		}

		remove() {
			return this.#passingOnChangeOfReach(() => super.remove());
		}

		#passingOnChangeOfReach(change) {
			const isActive = mode.isActive();
			const before = isActive ? cuttingReach(this) : null;
			const result = change();
			if (isActive) {
				const after = cuttingReach(this);
				if (before?.signature !== after?.signature) {
					// An unbounded reach changes everything. The source itself is made again too: core makes it from its document's
					// update before the hooks that update the source volumes it is cut by.
					const rectangles = [before, after].filter(Boolean).map(reach => reach.rectangle);
					shapeValidity.markChanged(rectangles.every(Boolean) ? rectangles : null, {lighting: true, vision: true});
				}
			}
			return result;
		}

		_couldShapesChange(changes) {
			if (!mode.isActive()) {
				return super._couldShapesChange(changes);
			}
			return !foundry.utils.isEmpty(changes) || shapeValidity.needsNewShape(this);
		}
	};

function lightSourceClass(Base) {
	return class F2eLightSource extends SourceMixin(Base) {
		get requiresEdges() {
			return mode.isActive() ? false : super.requiresEdges;
		}

		testPoint(point) {
			if (gridSpaces.isGridLight(this)) {
				const lit = gridSpaces.testGridPoint(this, point);
				if (lit !== undefined) {
					return lit;
				}
			}
			return loaders.isWasmReady() ? light.testLightPoint(this, point) : super.testPoint(point);
		}

		// a light drawn by grid spaces is swept farther, its spaces then kept by grid distance (grid-spaces.js)
		_getPolygonConfiguration() {
			const config = super._getPolygonConfiguration();
			if (gridSpaces.isGridLight(this)) {
				config.radius *= gridSpaces.GRID_REACH;
			}
			return config;
		}

		// every layer's shader measures its distance in 3D, by the drops its mesh carries (zero where none are known)
		_configureShaders() {
			const shaders = super._configureShaders();
			for (const layer in shaders) {
				shaders[layer] = lightShaders.shaderIn3d(shaders[layer]);
			}
			return shaders;
		}

		_updateGeometry() {
			if (!mesh.updateSourceGeometry(this, this.shape)) {
				super._updateGeometry();
				mesh.addZeroDrops(this._geometry);
			}
		}
	};
}

function darknessSourceClass(Base) {
	return class F2eDarknessSource extends SourceMixin(Base) {
		get requiresEdges() {
			return mode.isActive() ? false : super.requiresEdges;
		}

		testPoint(point) {
			return loaders.isWasmReady() ? light.testDarknessPoint(this, point) : super.testPoint(point);
		}

		_updateGeometry() {
			if (!mesh.updateSourceGeometry(this, this._visualShape ?? this.shape)) {
				super._updateGeometry();
			}
		}
	};
}

function visionSourceClass(Base) {
	return class F2eVisionSource extends SourceMixin(Base) {
		_updateGeometry() {
			if (!mesh.updateSourceGeometry(this, this.shape)) {
				super._updateGeometry();
			}
		}
	};
}

function soundSourceClass(Base) {
	return class F2eSoundSource extends SourceMixin(Base) {
		testPoint(point) {
			return loaders.isWasmReady() ? sound.testSoundPoint(this, point) : super.testPoint(point);
		}

		_createShapes() {
			if (!loaders.isWasmReady()) {
				return super._createShapes();
			}
			this._deleteEdges();
			this.shape = sound.soundShape(this);
		}
	};
}

// The effects group (CONFIG.Canvas.groups.effects), subclassed from whatever the system set. Core initializes a light with a
// priority only along with darkness (initializePriorityLightSources, for its edges): with no darkness on the scene it would
// never be made again for a barrier change near it.
function effectsGroupClass(Base) {
	return class F2eEffectsCanvasGroup extends Base {
		initializeLightSources() {
			super.initializeLightSources();
			if (mode.isActive() && !this.darknessSources.size) {
				for (const source of this.lightSources) {
					if (source.priority > 0) {
						source.initialize();
					}
				}
			}
		}
	};
}

export function install() {
	// after the system's init, so a class it set is the base
	Hooks.once('setup', () => {
		const canvasConfig = CONFIG.Canvas;
		canvasConfig.lightSourceClass = lightSourceClass(canvasConfig.lightSourceClass);
		canvasConfig.darknessSourceClass = darknessSourceClass(canvasConfig.darknessSourceClass);
		canvasConfig.visionSourceClass = visionSourceClass(canvasConfig.visionSourceClass);
		canvasConfig.soundSourceClass = soundSourceClass(canvasConfig.soundSourceClass);
		canvasConfig.groups.effects.groupClass = effectsGroupClass(canvasConfig.groups.effects.groupClass);
	});
	gridSpaces.install(shapeValidity.markSourceChanged);
}
