// The source classes (CONFIG.Canvas.*SourceClass), subclassed from the system's. In 3D mode lights and darknesses make no
// edges (their volumes cut the others in 3D, and a cutting source's change of reach remakes the sources around it), and shapes
// are kept while nothing they depend on changed (shape-validity.js). Points test by the raycast, shapes mesh in the crate,
// lights measure distance in 3D (light-shaders.js) or by grid spaces (grid-spaces.js), and a sound's shape is a circle.

import * as loaders from '../crate/loader.js';
import * as sync from '../sync.js';
import * as gridSpaces from './grid-spaces.js';
import * as light from './light.js';
import * as lightShaders from './light-shaders.js';
import * as mode from './mode.js';
import * as shapeValidity from './shape-validity.js';
import * as sound from './sound.js';
import * as visionRange from './vision-range.js';
import * as mesh from './visualizer/mesh.js';

// An active darkness or priority light's range and what decides it; null for other sources.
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

// A cutting source's change of reach is passed on whether it is made again, added (core adds a placeable's source after
// making it) or removed.
const SourceMixin = Base =>
	class extends Base {
		initialize(data = {}, options = {}) {
			// recorded as made before its change of reach is passed on, which can need it made again
			const result = this.#passingOnChangeOfReach(() => {
				const updateIdBefore = this.updateId;
				const initialized = super.initialize(data, options);
				// a kept shape gets its new mesh by configuring again, as core does after making a shape
				const isGeometryChanged = shapeValidity.takeGeometryChange(this);
				if (this.updateId !== updateIdBefore) {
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
			const reachBefore = isActive ? cuttingReach(this) : null;
			const result = change();
			if (isActive) {
				const reachAfter = cuttingReach(this);
				if (reachBefore?.signature !== reachAfter?.signature) {
					// an unbounded reach changes everything; the source itself too, since core makes it before the source volumes update
					const rectangles = [reachBefore, reachAfter].filter(Boolean).map(reach => reach.rectangle);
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
			return gridSpaces.testGridPoint(this, point) ?? (mode.isRaycastDetection() ? light.testLightPoint(this, point) : super.testPoint(point));
		}

		// swept farther, then its spaces kept by grid distance
		_getPolygonConfiguration() {
			const config = super._getPolygonConfiguration();
			if (gridSpaces.isBySpaces(this)) {
				config.radius = gridSpaces.sweepRadius(config.radius, canvas.grid);
			}
			return config;
		}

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
			return gridSpaces.testGridPoint(this, point) ?? (mode.isRaycastDetection() ? light.testDarknessPoint(this, point) : super.testPoint(point));
		}

		// by grid spaces: swept farther instead of padded, then its spaces kept by grid distance (raycast-polygon.js)
		_getPolygonConfiguration() {
			const config = super._getPolygonConfiguration();
			if (gridSpaces.isBySpaces(this) && config.radius > 0) {
				config.radius = gridSpaces.sweepRadius(this.radius, canvas.grid);
			}
			return config;
		}

		// core cuts a padded shape back to a circle of the radius; by spaces the spaces are the shape, drawn and tested alike
		_createShapes() {
			super._createShapes();
			if (gridSpaces.isBySpaces(this) && this._visualShape) {
				this.shape = this._visualShape;
				this._visualShape = null;
			}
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
		// the vision and light-perception ranges in 3D (vision-range.js)
		_createRestrictedPolygon() {
			return visionRange.rangePolygon(this, this.radius || this.data.externalRadius, 'vision') ?? super._createRestrictedPolygon();
		}

		_createLightPolygon() {
			return visionRange.rangePolygon(this, this.lightRadius, 'light') ?? super._createLightPolygon();
		}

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
			return mode.isRaycastDetection() ? sound.testSoundPoint(this, point) : super.testPoint(point);
		}

		// core's sweep when the raycast does not decide audibility
		_createShapes() {
			if (!mode.isRaycastDetection()) {
				return super._createShapes();
			}
			this._deleteEdges();
			this.shape = sound.soundShape(this);
		}
	};
}

// Core initializes priority lights only along with darkness, so with no darkness a barrier change would never reach them.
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
		canvasConfig.groups.effects.groupClass = effectsGroupClass(canvasConfig.groups.effects.groupClass);
		// set before the canvas is made, which waits for the crate (perception/index.js); core's stay if it failed
		loaders.wasmReady.then(isLoaded => {
			if (isLoaded) {
				canvasConfig.lightSourceClass = lightSourceClass(canvasConfig.lightSourceClass);
				canvasConfig.darknessSourceClass = darknessSourceClass(canvasConfig.darknessSourceClass);
				canvasConfig.visionSourceClass = visionSourceClass(canvasConfig.visionSourceClass);
				canvasConfig.soundSourceClass = soundSourceClass(canvasConfig.soundSourceClass);
			}
		});
	});
	gridSpaces.install(shapeValidity.markSourceChanged, shapeValidity.markChanged);
}
