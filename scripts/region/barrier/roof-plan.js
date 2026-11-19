// Drawn on its Region at half opacity while the Regions layer is active:
// each face shaded by the way it faces (lit from the north-west), with the ridge, hip and valley lines between faces. While
// a Define Barrier's window is open the plan previews the roof as its fields stand (previewRoofPlan), on any layer.

import {isDefineBarrier, regionRoofFaces} from '../../documents/barriers.js';
import {listenToBarrierRegions} from '../../documents/document-changes.js';
import {gridUnitPixels} from '../../documents/grid.js';
import * as patch from '../../foundry/patch.js';
import {signedArea} from '../../geometry/clipper.js';

const SHADING_LIGHT_DIRECTION = (() => {
	const [x, y, z] = [-1, -1, 1.5];
	const length = Math.hypot(x, y, z);
	return {x: x / length, y: y / length, z: z / length};
})();

function faceBrightness(plane, pixelsPerUnit) {
	const [x, y, z] = [-pixelsPerUnit * plane.b, -pixelsPerUnit * plane.c, 1];
	return Math.max(0, (x * SHADING_LIGHT_DIRECTION.x + y * SHADING_LIGHT_DIRECTION.y + z * SHADING_LIGHT_DIRECTION.z) / Math.hypot(x, y, z));
}

// The roof a Define Barrier's open window previews, by region id (null: none): it overrides the saved roof on the region and
// on the copy core shows while the region's own window is open (which draws it on that window's shapes as they stand).
const roofPreviewByRegionId = new Map();

const isPlanShown = region => region.layer.active || roofPreviewByRegionId.has(region.document.id);

// The region and, while its window is open, core's copy of it there (PlaceableConfig#_createPreview).
const regionObjects = document => [document.object, ...(canvas.regions?._configPreview?.children ?? []).filter(object => object.document?.id === document.id)].filter(object => object?.f2eRoofPlan);

function drawRoofPlan(region) {
	const plan = region.f2eRoofPlan;
	if (!plan || plan.destroyed) return;
	for (const child of plan.removeChildren()) child.destroy();
	plan.visible = isPlanShown(region);
	const document = region.document;
	const scene = document.parent;
	const pixelsPerUnit = gridUnitPixels(scene.grid);
	const hasPreview = roofPreviewByRegionId.has(document.id);
	const preview = roofPreviewByRegionId.get(document.id);
	const roofedTop = hasPreview ? preview && regionRoofFaces(document, preview) : regionRoofFaces(document);
	if (!roofedTop) return;

	const uiScale = canvas.dimensions.uiScale;
	const faces = plan.addChild(new PIXI.Graphics());
	for (const {plane, paths} of roofedTop.pieces) {
		const shade = Math.round(255 * (0.15 + 0.85 * faceBrightness(plane, pixelsPerUnit)));
		faces.beginFill((shade << 16) | (shade << 8) | shade, 0.45);
		for (const path of paths) if (signedArea(path) > 0) faces.drawPolygon(path);
		for (const path of paths) {
			if (signedArea(path) >= 0) continue;
			faces.beginHole().drawPolygon(path).endHole();
		}
		faces.endFill();
	}
	// the ridge and hip lines: every piece's outline (the region's own border is core's)
	faces.lineStyle({width: 2 * uiScale, color: 0x000000, alpha: 0.7, alignment: 0.5});
	for (const {paths} of roofedTop.pieces) for (const path of paths) faces.drawPolygon(path);
}

function redrawRoofPlanOf(document) {
	if (document) for (const region of regionObjects(document)) drawRoofPlan(region);
}

// Shown whatever layer is active. roof null previews no roof; undefined ends the preview.
export function previewRoofPlan(document, roof) {
	if (!document) return;
	if (roof === undefined) roofPreviewByRegionId.delete(document.id);
	else roofPreviewByRegionId.set(document.id, roof);
	redrawRoofPlanOf(document);
}

export function install() {
	Hooks.once('init', () => {
		// the plan sits under the region's measurements, border and controls
		patch.add('foundry.canvas.placeables.Region.prototype._draw', async (wrapped, region, ...args) => {
			const result = await wrapped(...args);
			region.f2eRoofPlan = new PIXI.Container();
			region.f2eRoofPlan.eventMode = 'none';
			region.f2eRoofPlan.alpha = 0.5;
			region.addChildAt(region.f2eRoofPlan, Math.max(0, region.getChildIndex(region._measurementLines)));
			drawRoofPlan(region);
			return result;
		});
		// the shapes changed (core refreshes the border when the geometry changes)
		patch.add('foundry.canvas.placeables.Region.prototype._refreshBorder', (wrapped, region, ...args) => {
			const result = wrapped(...args);
			drawRoofPlan(region);
			return result;
		});
		listenToBarrierRegions(isDefineBarrier, redrawRoofPlanOf);
		const updatePlanVisibility = layer => {
			for (const region of layer.placeables) if (region.f2eRoofPlan) region.f2eRoofPlan.visible = isPlanShown(region);
		};
		Hooks.on('activateRegionLayer', updatePlanVisibility);
		Hooks.on('deactivateRegionLayer', updatePlanVisibility);
	});
}
