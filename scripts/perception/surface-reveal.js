// Reveal Under Surfaces: core opens a higher level's art (and Surface-occluded tiles) only where an occluding region is over
// the token, so a room seen through its door stays roofed. This adds core's Vision occlusion to that art, with each token's
// line of sight cut to the occluding regions above its eyes (the line of sight's origin: with its feet below a surface and its
// eyes above, a token sees over the surface, not under it), so art over open ground (a bridge) stays when seen from beneath.
//
// The cut lines of sight go into a second texture of core's occlusion mask, its own channels but for vision, which only that
// art reads (its shaders, RevealSamplerShader and its depth shader, bind it in place of the mask's): meshes the GM gave
// core's Vision occlusion keep the full line of sight.

import * as patches from '../foundry/patch.js';
import * as settings from '../foundry/setting.js';
import * as clippers from '../geometry/clipper.js';
import * as overheadTops from './overhead-tops.js';
import * as surfaceMemory from './surface-memory.js';
import * as visibilityGroup from './visibility-group.js';
import * as polygonHoles from './visualizer/polygon-holes.js';

const SETTING_KEY = 'general.visualization.reveal-under-surfaces';

// On a mesh given Vision occlusion here: the occlusion modes it had before.
const OWN_OCCLUSION_MODES = Symbol('f2e-grid-enhancements.ownOcclusionModes');

const EMPTY_POLYGON = new PIXI.Polygon([]);

// Each occlusion mask's second texture and the graphics drawn into its vision channel ({renderTexture, tokens}).
const revealTargets = new WeakMap();

// The texture the art revealed here reads occlusion from: the mask's second texture, else the mask's own.
function revealTexture() {
	const mask = canvas.masks?.occlusion;
	return (mask && revealTargets.get(mask)?.renderTexture) ?? mask?.renderTexture;
}

let RevealSamplerShader = null;

// Core's primary shader and its depth shader, reading occlusion from revealTexture. Each has its own batch plugin, so its
// meshes are batched apart from those reading the mask's own texture. Registered before the PIXI application is made.
function registerRevealShaders() {
	const {PrimaryBaseSamplerShader, DepthSamplerShader} = foundry.canvas.rendering.shaders;
	class RevealDepthSamplerShader extends DepthSamplerShader {
		static classPluginName = 'f2eRevealDepth';

		static _preRenderBatch(batchRenderer) {
			super._preRenderBatch(batchRenderer);
			batchRenderer.renderer.texture.bind(revealTexture(), batchRenderer._shader.uniforms.occlusionTexture);
		}

		_preRender(mesh, renderer) {
			super._preRender(mesh, renderer);
			this.uniforms.occlusionTexture = revealTexture();
		}
	}
	RevealSamplerShader = class RevealSamplerShader extends PrimaryBaseSamplerShader {
		static classPluginName = 'f2eRevealOcclusion';

		static depthShaderClass = RevealDepthSamplerShader;

		static _preRenderBatch(batchRenderer) {
			super._preRenderBatch(batchRenderer);
			batchRenderer.renderer.texture.bind(revealTexture(), batchRenderer._shader.uniforms.occlusionTexture);
		}

		_preRender(mesh, renderer) {
			super._preRender(mesh, renderer);
			this.uniforms.occlusionTexture = revealTexture();
		}
	};
	RevealDepthSamplerShader.registerPlugin({force: true});
	RevealSamplerShader.registerPlugin({force: true});
}

// Vision occlusion is added only to a mesh with core's primary shader, which is swapped for RevealSamplerShader: a mesh
// with another (a module's) is left as it is, as it would read the full line of sight.
function setVisionOcclusion(mesh, ownModes, add) {
	const M = CONST.OCCLUSION_MODES;
	const PrimaryBaseSamplerShader = foundry.canvas.rendering.shaders.PrimaryBaseSamplerShader;
	if (add && RevealSamplerShader && (mesh.shader?.constructor === PrimaryBaseSamplerShader || mesh.shader instanceof RevealSamplerShader)) {
		if (!(mesh.shader instanceof RevealSamplerShader)) {
			mesh.setShaderClass(RevealSamplerShader);
		}
		mesh.occlusionMode = ownModes | M.VISION;
		mesh[OWN_OCCLUSION_MODES] = ownModes;
	} else if (mesh[OWN_OCCLUSION_MODES] !== undefined) {
		mesh.occlusionMode = ownModes;
		delete mesh[OWN_OCCLUSION_MODES];
		if (mesh.shader instanceof RevealSamplerShader) {
			mesh.setShaderClass(PrimaryBaseSamplerShader);
		}
	}
}

// Core names a level's meshes `Level.<index>.<background|foreground>`.
const levelIndexOfMesh = mesh => Number(mesh.name?.split('.')[1]);

function revealLevelTextures() {
	const isOn = settings.get(SETTING_KEY);
	const viewedIndex = canvas.level?.index;
	for (const mesh of canvas.primary?.levelTextures ?? []) {
		setVisionOcclusion(mesh, CONST.OCCLUSION_MODES.SURFACE, isOn && levelIndexOfMesh(mesh) !== viewedIndex);
	}
}

// Core's Tile#_refreshMesh sets the mesh's occlusion modes from the tile's again, so this follows every refresh of it.
function revealTile(tile) {
	const mesh = tile.mesh;
	if (!mesh) {
		return;
	}
	const M = CONST.OCCLUSION_MODES;
	const ownModes = tile.document.occlusion.modes.reduce((modes, mode) => modes | mode, M.NONE);
	const isAboveViewedLevel = canvas.level && tile.document.elevation > canvas.level.elevation.top;
	setVisionOcclusion(mesh, ownModes, settings.get(SETTING_KEY) && isAboveViewedLevel && !!(ownModes & M.SURFACE) && !(ownModes & M.VISION));
}

function revealAll() {
	if (!canvas?.ready) {
		return;
	}
	revealLevelTextures();
	for (const tile of canvas.tiles?.placeables ?? []) {
		revealTile(tile);
	}
}

// Without an active vision source core turns Vision occlusion into Fade occlusion of the whole object whenever a token is
// under its bounds, which for a level's art is the whole scene. Fade is left out of meshes that did not have it.
function keepFadeOffWithoutVision() {
	patches.add('foundry.canvas.primary.PrimarySpriteMesh.prototype.updateTransform', (wrapped, mesh, ...args) => {
		const result = wrapped(...args);
		const ownModes = mesh[OWN_OCCLUSION_MODES];
		if (ownModes !== undefined && !(ownModes & CONST.OCCLUSION_MODES.FADE)) {
			mesh._occlusionState.fade = 0;
		}
		return result;
	});
}

// A region's outlines and holes as flat paths, wound for the non-zero fill.
const regionPathsByPolygonTree = new WeakMap();
function regionPaths(region) {
	const polygonTree = region.polygonTree;
	let paths = regionPathsByPolygonTree.get(polygonTree);
	if (!paths) {
		regionPathsByPolygonTree.set(polygonTree, (paths = region.clipperPaths.map(path => clippers.fromClipperPath(path))));
	}
	return paths;
}

// The occluding regions' outlines and holes above the elevation, as flat paths.
function surfacePathsAbove(surfaces, elevation) {
	const paths = [];
	const regions = new Set();
	for (const {region, elevation: surfaceElevation} of surfaces) {
		if (surfaceElevation <= elevation || !region?.polygonTree || regions.has(region)) {
			continue;
		}
		regions.add(region);
		paths.push(...regionPaths(region));
	}
	return paths;
}

// The paths inside the occluding regions above the elevation, less the cut-away paths, as a PolyTree; or null.
function pathsInSurfaces(paths, surfaces, elevation, cutAwayPaths = []) {
	const clipPaths = surfacePathsAbove(surfaces, elevation);
	if (!clipPaths.length || !paths.length) {
		return null;
	}
	if (!cutAwayPaths.length) {
		return clippers.clipTree(paths, clipPaths, ClipperLib.ClipType.ctIntersection);
	}
	return clippers.clipTree(cachedIntersection(paths, clipPaths), cutAwayPaths, ClipperLib.ClipType.ctDifference);
}

// Remembered areas (surface-memory.js) change only when they grow, which makes a new list of paths, and regions' paths only
// with their shapes (regionPaths); their intersection is kept until either changes.
const intersectionsByPaths = new WeakMap();
function cachedIntersection(paths, clipPaths) {
	const cached = intersectionsByPaths.get(paths);
	if (cached?.clipPaths.length === clipPaths.length && cached.clipPaths.every((path, index) => path === clipPaths[index])) {
		return cached.inside;
	}
	const inside = clippers.intersection(paths, clipPaths);
	intersectionsByPaths.set(paths, {clipPaths, inside});
	return inside;
}

function drawInVisionChannel(mask, graphics, tree, elevation) {
	if (!tree?.ChildCount()) {
		return;
	}
	graphics.beginFill(0xffff00 | Math.round(mask.mapElevation(elevation) * 255));
	foundry.data.PolygonTree.fromClipperPolyTree(tree).drawShape(graphics);
	graphics.endFill();
}

// The mask's second texture, made the first time: drawn with the mask, from its own graphics (left out of the mask's texture)
// and the mask's surfaces.
function revealTargetOf(mask) {
	let target = revealTargets.get(mask);
	if (target && !target.tokens.destroyed) {
		return target;
	}
	const tokens = mask.addChild(new PIXI.LegacyGraphics());
	tokens.blendMode = PIXI.BLEND_MODES.MIN_ALL;
	tokens.renderable = false;
	const renderTexture = mask.createRenderTexture({
		clearColor: mask.clearColor,
		renderFunction(renderer) {
			tokens.renderable = true;
			tokens.render(renderer);
			tokens.renderable = false;
			this.surfaces.render(renderer);
		}
	});
	renderTexture.baseTexture.alphaMode = PIXI.ALPHA_MODES.NO_PREMULTIPLIED_ALPHA;
	renderTexture.baseTexture.update();
	target = {renderTexture, tokens};
	revealTargets.set(mask, target);
	return target;
}

// What the user's tokens see now, as flat paths, but for the sources hidden behind their drag previews.
function visiblePaths(hiddenSources) {
	const paths = [];
	for (const source of canvas.effects.visionSources) {
		if (source.active && source.los && !hiddenSources.has(source)) {
			paths.push(...polygonHoles.shapePaths(source.los));
		}
	}
	return paths;
}

// Drag previews with vision, which core leaves out of its occludable tokens.
const previewsWithVision = () => (canvas.tokens.preview?.children ?? []).filter(token => token.vision?.active && token.vision.los);

// Core maps elevations to channel values by those of what it draws (its occludable tokens and occluded surfaces), so others
// are added as surfaces that draw nothing; it takes a surface's elevation as the next number down.
function withMappedElevations(mask, elevations, draw) {
	const placeholders = elevations.map(elevation => ({elevation: Math.nextUp(elevation), region: {polygonTree: {drawShape() {}}}}));
	for (const placeholder of placeholders) {
		mask.occludedSurfaces.add(placeholder);
	}
	try {
		return draw();
	} finally {
		for (const placeholder of placeholders) {
			mask.occludedSurfaces.delete(placeholder);
		}
	}
}

// The mask's second texture is drawn as core draws the mask (its radial and vision shapes, into the second texture's
// graphics), but with the lines of sight emptied; then each is drawn cut down to the occluding regions above its origin, with
// the channel value of the origin's elevation. Areas remembered under the surfaces (surface-memory.js) are drawn too,
// outside what is seen now. A drag preview's line of sight is drawn in place of its token's. On a viewed level without occluding surfaces the lines of sight are drawn whole. Core then
// draws the mask itself as ever.
function cutLineOfSightToSurfaces() {
	patches.add('foundry.canvas.layers.CanvasOcclusionMask.prototype._updateOcclusionMask', (wrapped, mask, ...args) => {
		if (!settings.get(SETTING_KEY) || !RevealSamplerShader) {
			return wrapped(...args);
		}
		const target = revealTargetOf(mask);
		const surfaces = canvas.level ? canvas.scene.getSurfaces({level: canvas.level.id, occlusion: true}) : [];
		const emptied = [];
		for (const token of surfaces.length ? canvas.tokens.placeables : []) {
			const vision = token.vision;
			if (!vision?.active || !vision.los) {
				continue;
			}
			emptied.push({token, vision, los: vision.los, elevation: overheadTops.elevationSeenFrom(vision)});
			vision.los = EMPTY_POLYGON;
		}
		const previews = previewsWithVision().map(token => ({token, los: token.vision.los, elevation: overheadTops.elevationSeenFrom(token.vision)}));
		// the lines of sight's, and just below each surface, where remembered areas are drawn from (surface-memory.js)
		const elevations = [...[...emptied, ...previews].map(({elevation}) => elevation), ...new Set(surfaces.map(surface => Math.nextDown(surface.elevation)))];
		// the same for both textures, so their channel values agree
		const drawMask = () => withMappedElevations(mask, elevations, () => wrapped(...args));
		const maskTokens = mask.tokens;
		mask.tokens = target.tokens;
		try {
			drawMask();
		} finally {
			mask.tokens = maskTokens;
			for (const {vision, los} of emptied) {
				vision.los = los;
			}
		}
		const result = drawMask();
		const hiddenSources = visibilityGroup.sourcesBehindPreviews();
		const occludable = new Set(canvas.tokens._getOccludableTokens());
		const isRemembering = surfaces.length > 0 && surfaceMemory.isExploring();
		for (const {token, los, elevation} of emptied) {
			if (!occludable.has(token) || hiddenSources.has(token.vision)) {
				continue;
			}
			const inSurfaces = pathsInSurfaces(polygonHoles.shapePaths(los), surfaces, elevation);
			drawInVisionChannel(mask, target.tokens, inSurfaces, elevation);
			if (isRemembering && inSurfaces?.ChildCount()) {
				surfaceMemory.remember(
					surfaces,
					elevation,
					ClipperLib.Clipper.PolyTreeToPaths(inSurfaces).map(path => clippers.fromClipperPath(path))
				);
			}
		}
		for (const {token, los, elevation} of previews) {
			if (!occludable.has(token._original)) {
				continue;
			}
			drawInVisionChannel(mask, target.tokens, pathsInSurfaces(polygonHoles.shapePaths(los), surfaces, elevation), elevation);
		}
		if (isRemembering) {
			const visible = visiblePaths(hiddenSources);
			for (const {elevation, paths} of surfaceMemory.remembered(surfaces)) {
				drawInVisionChannel(mask, target.tokens, pathsInSurfaces(paths, surfaces, elevation, visible), elevation);
			}
		}
		mask.renderDirty = true;
		return result;
	});
}

// Core opens every occluding surface under the mouse, whole, wherever the mouse is on ground that is seen or explored. Fog has
// no height, so ground is explored too once the top of a surface over it was seen, and the mouse would open what is under it.
// While a token's vision is shown what it saw under a surface is open already, so the mouse opens nothing.
const OFF_EVERY_SURFACE = Object.freeze({x: -1e9, y: -1e9});
const isShowingVision = () => canvas.effects.visionSources.some(source => source.active);

function keepSurfacesClosedUnderMouse() {
	// the mask's own handler, a private method it registers as it is made
	patches.add('foundry.canvas.Canvas.prototype.registerMouseMoveHandler', (wrapped, _canvas, handler, priority, context, ...args) => {
		if (!(context instanceof foundry.canvas.layers.CanvasOcclusionMask)) {
			return wrapped(handler, priority, context, ...args);
		}
		const handlerOffSurfaces = function (mousePosition, ...handlerArgs) {
			const isKeptClosed = settings.get(SETTING_KEY) && isShowingVision();
			return handler.call(this, isKeptClosed ? OFF_EVERY_SURFACE : mousePosition, ...handlerArgs);
		};
		return wrapped(handlerOffSurfaces, priority, context, ...args);
	});
}

function registerRevealUnderSurfacesSetting() {
	settings.register(
		SETTING_KEY,
		new foundry.data.fields.BooleanField({
			required: true,
			persisted: true,
			nullable: false,
			initial: true
		})
	);
	settings.listen(SETTING_KEY, () => {
		revealAll();
		if (canvas?.ready) {
			canvas.perception.update({refreshOcclusion: true});
		}
	});
}

export function install() {
	Hooks.once('canvasConfig', registerRevealShaders);
	Hooks.once('init', () => {
		registerRevealUnderSurfacesSetting();
		keepFadeOffWithoutVision();
		cutLineOfSightToSurfaces();
		keepSurfacesClosedUnderMouse();
	});
	Hooks.on('canvasReady', revealAll);
	Hooks.on('refreshTile', (tile, flags) => {
		if (flags.refreshMesh) {
			revealTile(tile);
		}
	});
}
