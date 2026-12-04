// Core opens the art of a higher level, and a tile with Surface occlusion, above a token only where an occluding Define
// Surface region is over the token: a room's roof opens when the token walks in, and a room seen through its door stays
// roofed. With the Reveal Under Surfaces setting on, a token's line of sight also opens them where it reaches into an
// occluding region above the token. That is core's Vision occlusion, added to that art and those tiles, with each token's
// line of sight cut down to the occluding regions above it before it is drawn into the occlusion mask, so art over open
// ground (a bridge, a crane, a walkway) stays where the token only sees beneath it. Opened art is hidden outright, as core
// hides it under a surface. The viewed level's own art, and tiles at or below its top, keep core's behavior.

import * as patches from '../foundry/patch.js';
import * as settings from '../foundry/setting.js';
import * as clippers from '../geometry/clipper.js';
import * as polygonHoles from './visualizer/polygon-holes.js';

const SETTING_KEY = 'general.visualization.reveal-under-surfaces';

// On a mesh given Vision occlusion here: the occlusion modes it had before.
const OWN_OCCLUSION_MODES = Symbol('f2e-grid-enhancements.ownOcclusionModes');

const EMPTY_POLYGON = new PIXI.Polygon([]);

function setVisionOcclusion(mesh, ownModes, add) {
	const M = CONST.OCCLUSION_MODES;
	if (add) {
		mesh.occlusionMode = ownModes | M.VISION;
		mesh[OWN_OCCLUSION_MODES] = ownModes;
	} else if (mesh[OWN_OCCLUSION_MODES] !== undefined) {
		mesh.occlusionMode = ownModes;
		delete mesh[OWN_OCCLUSION_MODES];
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

// The line of sight (with the visualizer's holes and islands) inside the occluding regions above the elevation, or null.
function lineOfSightInSurfaces(los, surfaces, elevation) {
	const clipPaths = [];
	const regions = new Set();
	for (const {region, elevation: surfaceElevation} of surfaces) {
		if (surfaceElevation <= elevation || !region?.polygonTree || regions.has(region)) {
			continue;
		}
		regions.add(region);
		clipPaths.push(...regionPaths(region));
	}
	if (!clipPaths.length) {
		return null;
	}
	const tree = clippers.clipTree(polygonHoles.shapePaths(los), clipPaths, ClipperLib.ClipType.ctIntersection);
	return tree ? foundry.data.PolygonTree.fromClipperPolyTree(tree) : null;
}

// Core draws each occludable token's line of sight into the mask's vision channel. While it draws, the lines of sight are
// emptied; then each is drawn cut down to the occluding regions above its token, with the channel value core gives that
// token's elevation. Scenes without occluding surfaces on the viewed level are left to core.
function cutLineOfSightToSurfaces() {
	patches.add('foundry.canvas.layers.CanvasOcclusionMask.prototype._updateOcclusionMask', (wrapped, mask, ...args) => {
		const surfaces = settings.get(SETTING_KEY) && canvas.level ? canvas.scene.getSurfaces({level: canvas.level.id, occlusion: true}) : [];
		if (!surfaces.length) {
			return wrapped(...args);
		}
		const emptied = [];
		for (const token of canvas.tokens.placeables) {
			const vision = token.vision;
			if (!vision?.active || !vision.los) {
				continue;
			}
			emptied.push({token, vision, los: vision.los});
			vision.los = EMPTY_POLYGON;
		}
		let result;
		try {
			result = wrapped(...args);
		} finally {
			for (const {vision, los} of emptied) {
				vision.los = los;
			}
		}
		const occludable = new Set(canvas.tokens._getOccludableTokens());
		for (const {token, los} of emptied) {
			if (!occludable.has(token)) {
				continue;
			}
			const elevation = token.document.elevation;
			const inSurfaces = lineOfSightInSurfaces(los, surfaces, elevation);
			if (!inSurfaces) {
				continue;
			}
			mask.tokens.beginFill(0xffff00 | Math.round(mask.mapElevation(elevation) * 255));
			inSurfaces.drawShape(mask.tokens);
			mask.tokens.endFill();
		}
		mask.renderDirty = true;
		return result;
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
	Hooks.once('init', () => {
		registerRevealUnderSurfacesSetting();
		keepFadeOffWithoutVision();
		cutLineOfSightToSurfaces();
	});
	Hooks.on('canvasReady', revealAll);
	Hooks.on('refreshTile', (tile, flags) => {
		if (flags.refreshMesh) {
			revealTile(tile);
		}
	});
}
