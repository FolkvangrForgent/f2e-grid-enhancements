import * as loaders from '../../crate/loader.js';
import * as grids from '../../documents/grid.js';
import * as tokenDocuments from '../../documents/token.js';
import * as volumes from '../../documents/volume.js';
import * as logs from '../../foundry/log.js';
import * as settings from '../../foundry/setting.js';
import * as raycast from '../../raycast/index.js';
import * as auraShape from './aura-shape.js';

const callbacksAwaitingCanvas = new Set();
// Returns whether the callback was deferred until the canvas is ready.
function deferUntilCanvasReady(callback) {
	if (canvas?.ready) {
		return false;
	}
	if (!callbacksAwaitingCanvas.has(callback)) {
		callbacksAwaitingCanvas.add(callback);
		Hooks.once('canvasReady', () => {
			callbacksAwaitingCanvas.delete(callback);
			callback();
		});
	}
	return true;
}

export function redrawTokensWithAuras() {
	if (deferUntilCanvasReady(redrawTokensWithAuras)) {
		return;
	}
	for (const token of canvas.tokens?.placeables ?? []) {
		if (token.document.auras?.size) {
			token.renderFlags.set({redraw: true});
		}
	}
}

export const redrawAuras = foundry.utils.debounce(() => {
	if (deferUntilCanvasReady(redrawAuras)) {
		return;
	}
	const scene = canvas.scene;
	if (!scene) {
		return;
	}
	for (const tokenDocument of scene.tokens) {
		if (tokenDocument.auras?.size) {
			tokenDocument.object?.renderFlags.set({redraw: true});
		}
	}
	scene.checkAuras?.();
}, 100);

// Auras checked before the raycast loaded left barriers out (auraContainsToken)
export function install() {
	loaders.wasmReady.then(loaded => {
		if (loaded) {
			redrawAuras();
		}
	});
}

// A blocked surface point is pulled this far back toward the target's centre, so it is tested just inside the barrier.
const STEP_BACK_FROM_BLOCKER = 0.1;
// Surface points are tested in batches: one WebAssembly call each, while a reachable point early in the shuffled list still
// ends the test after few rays.
const SURFACE_POINTS_PER_BATCH = 8;

// A surface point, or where the ray to it from the target's centre is stopped, pulled back toward the centre.
function testPointOf(surfacePoint, blocker, targetCenter) {
	if (!blocker) {
		return surfacePoint;
	}
	const {point} = blocker;
	return {
		x: point.x + (targetCenter.x - point.x) * STEP_BACK_FROM_BLOCKER,
		y: point.y + (targetCenter.y - point.y) * STEP_BACK_FROM_BLOCKER,
		elevation: point.elevation + (targetCenter.elevation - point.elevation) * STEP_BACK_FROM_BLOCKER
	};
}

function isSuppressedByDefeat(token) {
	return settings.get('system.f2e.aura.defeated-disable') && !!(token.actor?.isDead || token.document.combatant?.defeated || token.actor?.statuses.has(CONFIG.specialStatusEffects.DEFEATED));
}

// Visual auras are blocked by sight walls, auditory ones by sound walls, others by movement walls.
function restrictionTypesOf(traits) {
	const restrictionTypes = [];
	if (traits.includes('auditory')) {
		restrictionTypes.push('sound');
	}
	if (traits.includes('visual')) {
		restrictionTypes.push('sight');
	}
	if (!traits.includes('auditory') && !traits.includes('visual')) {
		restrictionTypes.push('move');
	}
	return restrictionTypes;
}

export function allowAuras(wrapped, scene) {
	return grids.gridIsFeet(scene.grid) || grids.gridIsMeter(scene.grid);
}

// What was last drawn for each of the system's aura renderers (the shapes' keys, the texture, the highlight's polygons), kept
// here rather than on the renderer.
const drawnByRenderer = new WeakMap();
function drawnOf(renderer) {
	let drawn = drawnByRenderer.get(renderer);
	if (!drawn) {
		drawnByRenderer.set(renderer, (drawn = {}));
	}
	return drawn;
}

function auraCenter(renderer) {
	const {width, height} = renderer.token.mechanicalBounds;
	const topLeft = renderer.token.document.scene.grid.isGridless
		? renderer.token.document.getSnappedPosition()
		: renderer.token.document.scene.grid.getTopLeftPoint(
				volumes.volumeGridOffset(renderer.token.document.scene.grid, renderer.token.document, {
					width: tokenDocuments.tokenWidth(renderer.token),
					height: tokenDocuments.tokenHeight(renderer.token)
				})
			);
	return {x: topLeft.x + width / 2, y: topLeft.y + height / 2};
}

function auraShapeKey(renderer) {
	return `${renderer.radius}|${renderer.token.document.shape}|${renderer.token.document.width}|${renderer.token.document.height}`;
}

function auraShapePolygons(renderer) {
	const center = auraCenter(renderer);
	return auraShape
		.tokenAuraPolygons(renderer.token, renderer.radius, false)
		.map(polygon => new PIXI.Polygon(polygon.points.map((coordinate, index) => coordinate - (index % 2 === 0 ? center.x : center.y))));
}

async function loadAuraTexture(textureData) {
	const texture = await foundry.canvas.loadTexture(textureData.src, {fallback: 'icons/svg/hazard.svg'});
	if (!(texture instanceof PIXI.Texture)) {
		return null;
	}
	const isVideo = foundry.helpers.media.VideoHelper.hasVideoExtension(textureData.src);
	const sharedVideo = isVideo ? game.video.getVideoSource(texture) : null;
	if (!sharedVideo) {
		return texture;
	}
	texture.destroy();
	const videoTexture = await game.video.cloneTexture(sharedVideo);
	const video = game.video.getVideoSource(videoTexture) ?? sharedVideo;
	video.playbackRate = textureData.playbackRate;
	game.video.play(video, {
		volume: 0,
		offset: textureData.loop ? Math.random() * video.duration : 0,
		loop: textureData.loop
	});
	return videoTexture;
}

async function drawAuraTexture(renderer) {
	const textureData = renderer.appearance.texture;
	if (!textureData || renderer.token.isPreview) {
		return;
	}
	const shapeKey = auraShapeKey(renderer);
	if (!renderer.textureContainer) {
		renderer.textureContainer = new PIXI.Graphics();
		canvas.interface.grid.addChild(renderer.textureContainer);
	}
	const container = renderer.textureContainer;
	container.visible = true;
	positionAuraTexture(null, renderer);
	if (drawnOf(renderer).textureKey === shapeKey) {
		return;
	}
	drawnOf(renderer).textureKey = shapeKey;
	drawnOf(renderer).texture ??= loadAuraTexture(textureData);
	const texture = await drawnOf(renderer).texture;
	if (!texture || container.destroyed || drawnOf(renderer).textureKey !== shapeKey) {
		return;
	}
	const [outline, ...holes] = auraShapePolygons(renderer);
	if (!outline) {
		return;
	}
	const bounds = outline.getBounds();
	const size = textureData.scale * Math.max(bounds.width, bounds.height);
	const matrix = new PIXI.Matrix(size / texture.width, 0, 0, size / texture.height, size / 2, size / 2);
	container.clear().beginTextureFill({texture, alpha: textureData.alpha, matrix}).drawShape(outline);
	for (const hole of holes) {
		container.beginHole().drawShape(hole).endHole();
	}
	container.endFill();
}

export function positionAuraTexture(wrapped, renderer) {
	if (!renderer.textureContainer || renderer.textureContainer.destroyed) {
		return;
	}
	renderer.textureContainer.position.set(renderer.token.position.x + renderer.x, renderer.token.position.y + renderer.y);
}

export function drawAura(wrapped, renderer, showBorder) {
	const isHidden = renderer.token.document.hidden && !renderer.token.visible;
	if (isHidden || isSuppressedByDefeat(renderer.token)) {
		renderer.border.visible = false;
		if (renderer.textureContainer) {
			renderer.textureContainer.visible = false;
		}
		return;
	}
	const center = auraCenter(renderer);
	const snapped = renderer.token.document.getSnappedPosition();
	const shapeKey = auraShapeKey(renderer);
	if (drawnOf(renderer).borderKey !== shapeKey) {
		drawnOf(renderer).borderKey = shapeKey;
		renderer.border.clear();
	}
	const borderStyle = renderer.appearance.border;
	const isBorderDrawn = renderer.border.geometry.graphicsData.length > 0;
	if (!isBorderDrawn && borderStyle?.color != null && borderStyle?.alpha != null) {
		const [outline] = auraShapePolygons(renderer);
		if (outline) {
			renderer.border.lineStyle(renderer.token.document.scene.grid.thickness, borderStyle.color, borderStyle.alpha).drawShape(outline);
		}
	}
	renderer.x = center.x - snapped.x;
	renderer.y = center.y - snapped.y;
	renderer.border.visible = showBorder;
	if (!renderer.appearance.texture) {
		return;
	}
	return drawAuraTexture(renderer).catch(error => logs.warn('aura texture failed', error));
}

export function auraContainsToken(wrapped, tokenAura, token) {
	if (tokenAura.token.hidden || token.hidden || !tokenAura.token.object || !token.object) {
		return false;
	}
	if (isSuppressedByDefeat(tokenAura.token.object)) {
		return false;
	}
	if (token === tokenAura.token) {
		return true;
	}
	if (tokenAura.token.object.distanceTo(token.object) > tokenAura.radius) {
		return false;
	}
	const scene = tokenAura.token.object.scene;
	// Until the raycast loads: the system's own test on square grids, whose aura squares are only right there; elsewhere
	// within reach is enough, walls left out, as the system measures off square grids. Auras are checked again once it loads.
	if (!loaders.isWasmReady()) {
		return scene.grid.isSquare ? wrapped(token) : true;
	}
	const auraRadius = tokenAura.radius * grids.gridUnitPixels(scene.grid);
	// The centre between its bottom and the lowest barrier above its bottom, so a token under a low ceiling is tested beneath it.
	const reachableCenter = (tokenObject, restrictionType) => {
		const top = auraShape.tokenCenterTop(tokenObject);
		const bottom = auraShape.tokenCenterBottom(tokenObject);
		const center = {...(raycast.firstBlock(scene, bottom, top, {elevationBias: 'below', edgeRestrictionType: restrictionType})?.point ?? top)};
		center.elevation = (center.elevation + bottom.elevation) / 2;
		return center;
	};
	const centers = restrictionTypesOf(tokenAura.traits).map(restrictionType => ({
		restrictionType,
		aura: reachableCenter(tokenAura.token.object, restrictionType),
		target: reachableCenter(token.object, restrictionType)
	}));
	// shuffled, so a reachable point tends to turn up early
	const surfacePoints = [...auraShape.tokenSurfacePoints(token.object)];
	for (let index = surfacePoints.length - 1; index > 0; index--) {
		const swapIndex = Math.floor(Math.random() * (index + 1));
		[surfacePoints[index], surfacePoints[swapIndex]] = [surfacePoints[swapIndex], surfacePoints[index]];
	}
	for (let start = 0; start < surfacePoints.length; start += SURFACE_POINTS_PER_BATCH) {
		const batch = surfacePoints.slice(start, start + SURFACE_POINTS_PER_BATCH);
		for (const {restrictionType, aura: auraCenterPoint, target: targetCenter} of centers) {
			const blockers = raycast.firstBlocks(
				scene,
				batch.map(surfacePoint => [targetCenter, surfacePoint]),
				{edgeRestrictionType: restrictionType}
			);
			const rays = batch.map((surfacePoint, position) => [auraCenterPoint, testPointOf(surfacePoint, blockers[position], targetCenter)]);
			if (raycast.isAnyUnblocked(scene, rays, {edgeRestrictionType: restrictionType, radius: auraRadius})) {
				return true;
			}
		}
	}
	return false;
}

function highlightShapeKey(renderer) {
	return [auraShapeKey(renderer), renderer.token.document.x, renderer.token.document.y].join('|');
}

// The first polygon is the outline; the rest are holes (the token's own spaces).
const highlightPolygons = renderer => auraShape.tokenAuraPolygons(renderer.token, renderer.radius, true);

// As the system decides it before highlighting (AuraRenderer#highlight): a familiar through its master.
function isInEncounter(renderer) {
	const actor = renderer.token.actor;
	return !!(actor?.isOfType('familiar') ? actor.master?.combatant?.encounter.active : renderer.token.combatant?.encounter.active);
}

// Only during an active encounter, as the system does. The system redraws every token's auras on every visibility refresh, which is every frame while a token moves,
// so the shape is worked out only when it changes, and otherwise drawn again.
export function highlightAura(wrapped, renderer) {
	const layer = renderer.highlightLayer;
	if (!layer || isSuppressedByDefeat(renderer.token) || !isInEncounter(renderer)) {
		return;
	}
	const shapeKey = highlightShapeKey(renderer);
	if (drawnOf(renderer).highlightKey !== shapeKey) {
		drawnOf(renderer).highlightKey = shapeKey;
		drawnOf(renderer).highlightPolygons = highlightPolygons(renderer);
	}
	const [outline, ...holes] = drawnOf(renderer).highlightPolygons;
	if (!outline) {
		return;
	}
	const {color, alpha} = renderer.appearance.highlight;
	layer.beginFill(color, alpha);
	layer.drawShape(outline);
	for (const hole of holes) {
		layer.beginHole();
		layer.drawShape(hole);
		layer.endHole();
	}
	layer.endFill();
}
