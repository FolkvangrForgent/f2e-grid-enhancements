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
// - Shapes with holes and islands are meshed whole (visualizer/mesh.js).

import * as loaders from '../crate/loader.js';
import * as sync from '../sync.js';
import * as light from './light.js';
import * as mode from './mode.js';
import * as shapeValidity from './shape-validity.js';
import * as sound from './sound.js';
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
				if (this.updateId !== updateIdBefore) {
					shapeValidity.recordShapeMade(this);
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
			return mode.isRaycastDetection() ? light.testLightPoint(this, point) : super.testPoint(point);
		}

		_updateGeometry() {
			return mesh.meshingShape(this.shape, () => super._updateGeometry());
		}
	};
}

function darknessSourceClass(Base) {
	return class F2eDarknessSource extends SourceMixin(Base) {
		get requiresEdges() {
			return mode.isActive() ? false : super.requiresEdges;
		}

		testPoint(point) {
			return mode.isRaycastDetection() ? light.testDarknessPoint(this, point) : super.testPoint(point);
		}

		_updateGeometry() {
			return mesh.meshingShape(this._visualShape ?? this.shape, () => super._updateGeometry());
		}
	};
}

function visionSourceClass(Base) {
	return class F2eVisionSource extends SourceMixin(Base) {
		_updateGeometry() {
			return mesh.meshingShape(this.shape, () => super._updateGeometry());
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

export function install() {
	// after the system's init, so a class it set is the base
	Hooks.once('setup', () => {
		const canvasConfig = CONFIG.Canvas;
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
}
