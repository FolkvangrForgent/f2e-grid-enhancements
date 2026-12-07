// The visibility group (CONFIG.Canvas.groups.visibility), which draws what the user's tokens see and saves it to the fog of war,
// subclassed from whatever the system set. It decides which vision sources count while it draws, and the vision source class
// (sources.js) asks it:
// - While a token's drag preview has vision, the real token's is hidden, so only the preview's shows (isHidden).
// - Core draws visibility and saves it in one go, and leaves previews out of what it saves. So visibility is drawn in passes,
//   one for each way what tokens see is saved, with the vision sources of the other passes as previews (isLeftOut): what a
//   token sees of a level it is entering (fog-levels.js) goes to that level, and the tops of overhead surfaces it looks down
//   on (overhead-tops.js) to the levels they are on. The pass core would draw, saved whole to the viewed level, is the last.

import * as loaders from '../crate/loader.js';
import * as clippers from '../geometry/clipper.js';
import * as fogLevels from './fog-levels.js';
import * as mode from './mode.js';
import * as overheadTops from './overhead-tops.js';

// The sources hidden while visibility is drawn.
/** @type {Set<PointVisionSource>} */
let hiddenSources = new Set();

/**
 * @typedef {object} FogPass
 * @property {string} key
 * @property {string|null} levelId  The level it is saved to, or null for the viewed one.
 * @property {TopsCut|null} cut  The overhead tops left out of that level.
 */

const WHOLE_PASS_KEY = '';

// The pass being drawn, or null while visibility is drawn in core's alone.
/** @type {FogPass|null} */
let drawnPass = null;

/**
 * The vision sources of tokens whose drag preview has one, which shows in their place.
 * @returns {Set<PointVisionSource>}
 */
export function sourcesBehindPreviews() {
	const realSources = new Set();
	const visionSources = canvas.effects.visionSources;
	if (!mode.isOn() || !visionSources) {
		return realSources;
	}
	for (const visionSource of visionSources) {
		if (visionSource.isPreview) {
			const realVisionSource = visionSources.get(visionSource.sourceId.replace(/\.preview$/, ''));
			if (realVisionSource !== undefined && realVisionSource !== visionSource) {
				realSources.add(realVisionSource);
			}
		}
	}
	return realSources;
}

export const isHidden = visionSource => hiddenSources.has(visionSource);

// The pass visibility is being drawn and saved in, or null for core's own (fog-manager.js).
export const fogPassDrawn = () => (drawnPass?.key === WHOLE_PASS_KEY ? null : drawnPass);

// The pass for what the token sees from the elevation.
function fogPassOf(token, elevation) {
	const levelId = fogLevels.levelBeingEntered(token);
	const cut = overheadTops.topsCut(levelId ? canvas.scene.levels.get(levelId) : canvas.level, elevation);
	return {key: levelId || cut ? `${levelId ?? ''}|${cut?.key ?? ''}` : WHOLE_PASS_KEY, levelId, cut};
}

// Those other than core's own.
function fogPasses() {
	const passes = new Map();
	for (const token of fogLevels.exploringTokens()) {
		const pass = fogPassOf(token, token.vision?.active ? overheadTops.elevationSeenFrom(token.vision) : token.document.getVisionOrigin().elevation);
		if (pass.key !== WHOLE_PASS_KEY) {
			passes.set(pass.key, pass);
		}
	}
	return [...passes.values()];
}

/**
 * Whether what a vision source sees is left out of the fog being saved, as it belongs to another pass.
 * @param {PointVisionSource} visionSource
 * @returns {boolean}
 */
export function isLeftOut(visionSource) {
	if (!drawnPass) {
		return false;
	}
	const token = visionSource.object;
	const key = token instanceof foundry.canvas.placeables.Token ? fogPassOf(token, overheadTops.elevationSeenFrom(visionSource)).key : WHOLE_PASS_KEY;
	return key !== drawnPass.key;
}

// Draws what `draw` renders of the vision container with the paths erased from it.
let isErasing = false;
const erasersByVision = new WeakMap();
export function withErased(paths, draw) {
	const {vision} = canvas.visibility;
	let eraser = erasersByVision.get(vision);
	if (!eraser) {
		eraser = vision.addChild(new PIXI.LegacyGraphics());
		eraser.blendMode = PIXI.BLEND_MODES.ERASE;
		erasersByVision.set(vision, eraser);
	}
	const tree = clippers.clipTree(paths, [], ClipperLib.ClipType.ctUnion);
	eraser.clear().beginFill(0xff0000);
	foundry.data.PolygonTree.fromClipperPolyTree(tree).drawShape(eraser);
	eraser.endFill();
	eraser.visible = true;
	isErasing = true;
	try {
		draw();
	} finally {
		isErasing = false;
		eraser.visible = false;
		eraser.clear();
	}
}

function visibilityGroupClass(Base) {
	return class F2eCanvasVisibility extends Base {
		// an eraser drawn into the fog must erase only what is being drawn, not what was explored
		get needsContainment() {
			return super.needsContainment || isErasing;
		}

		refreshVisibility() {
			const passes = fogPasses();
			hiddenSources = sourcesBehindPreviews();
			try {
				for (const pass of passes) {
					drawnPass = pass;
					super.refreshVisibility();
				}
				drawnPass = passes.length ? {key: WHOLE_PASS_KEY, levelId: null, cut: null} : null;
				return super.refreshVisibility();
			} finally {
				drawnPass = null;
				hiddenSources = new Set();
			}
		}
	};
}

export function install() {
	// after the system's init, so a class it set is the base; with the vision source class, which it needs
	Hooks.once('setup', () =>
		loaders.wasmReady.then(isLoaded => {
			if (isLoaded) {
				const {visibility} = CONFIG.Canvas.groups;
				visibility.groupClass = visibilityGroupClass(visibility.groupClass);
			}
		})
	);
}
