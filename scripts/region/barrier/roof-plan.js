// A roof plan drawn on its region at half opacity on the Regions layer, faces shaded by slope, with ridge, hip and valley
// lines. A Define Barrier's open window previews its fields on any layer (previewRoofPlan).

import * as barrierDocuments from '../../documents/barriers.js';
import * as documentChanges from '../../documents/document-changes.js';
import * as grids from '../../documents/grid.js';
import * as patches from '../../foundry/patch.js';
import * as clippers from '../../geometry/clipper.js';

const SHADING_LIGHT_DIRECTION = (() => {
	const [x, y, z] = [-1, -1, 1.5];
	const length = Math.hypot(x, y, z);
	return {x: x / length, y: y / length, z: z / length};
})();

function faceBrightness(plane, pixelsPerUnit) {
	const [x, y, z] = [-pixelsPerUnit * plane.b, -pixelsPerUnit * plane.c, 1];
	return Math.max(0, (x * SHADING_LIGHT_DIRECTION.x + y * SHADING_LIGHT_DIRECTION.y + z * SHADING_LIGHT_DIRECTION.z) / Math.hypot(x, y, z));
}

// null previews no roof; it overrides the saved roof, also on core's copy while the region's window is open
const roofPreviewByRegionId = new Map();

// A region spans the levels it is on, but its roof stands between its eaves and its highest face: on the Regions layer the
// plan shows on a level those heights reach into, or while the region is controlled.
const ELEVATION_TOLERANCE = 1e-3;
function roofReachesViewedLevel(roofedTop) {
	const elevation = canvas.level?.elevation;
	if (!elevation) {
		return true;
	}
	const eaves = Math.min(...roofedTop.pieces.map(piece => piece.low));
	const highest = Math.max(...roofedTop.pieces.map(piece => piece.high));
	// a face's corners can work out a hair past its eave's height
	return eaves < (elevation.top ?? Infinity) - ELEVATION_TOLERANCE && highest > (elevation.bottom ?? -Infinity) + ELEVATION_TOLERANCE;
}

const isPlanShown = (region, roofedTop) => roofPreviewByRegionId.has(region.document.id) || (region.layer.active && (region.controlled || roofReachesViewedLevel(roofedTop)));

// Each Region placeable's roof plan, a child of it.
const roofPlanByRegion = new WeakMap();

// The region and, while its window is open, core's copy of it there (PlaceableConfig#_createPreview).
const regionObjects = document =>
	[document.object, ...(canvas.regions?._configPreview?.children ?? []).filter(object => object.document?.id === document.id)].filter(object => roofPlanByRegion.has(object));

function drawRoofPlan(region) {
	const plan = roofPlanByRegion.get(region);
	if (!plan || plan.destroyed) {
		return;
	}
	for (const child of plan.removeChildren()) {
		child.destroy();
	}
	const document = region.document;
	const scene = document.parent;
	const pixelsPerUnit = grids.gridUnitPixels(scene.grid);
	const hasPreview = roofPreviewByRegionId.has(document.id);
	const preview = roofPreviewByRegionId.get(document.id);
	const roofedTop = hasPreview ? preview && barrierDocuments.regionRoofFaces(document, preview) : barrierDocuments.regionRoofFaces(document);
	if (!roofedTop) {
		plan.visible = false;
		return;
	}
	plan.visible = isPlanShown(region, roofedTop);

	const uiScale = canvas.dimensions.uiScale;
	const faces = plan.addChild(new PIXI.Graphics());
	for (const {plane, paths} of roofedTop.pieces) {
		const shade = Math.round(255 * (0.15 + 0.85 * faceBrightness(plane, pixelsPerUnit)));
		faces.beginFill((shade << 16) | (shade << 8) | shade, 0.45);
		for (const path of paths) {
			if (clippers.signedArea(path) > 0) {
				faces.drawPolygon(path);
			}
		}
		for (const path of paths) {
			if (clippers.signedArea(path) >= 0) {
				continue;
			}
			faces.beginHole().drawPolygon(path).endHole();
		}
		faces.endFill();
	}
	// the ridge and hip lines: every piece's outline (the region's own border is core's)
	faces.lineStyle({width: 2 * uiScale, color: 0x000000, alpha: 0.7, alignment: 0.5});
	for (const {paths} of roofedTop.pieces) {
		for (const path of paths) {
			faces.drawPolygon(path);
		}
	}
}

function redrawRoofPlanOf(document) {
	if (document) {
		for (const region of regionObjects(document)) {
			drawRoofPlan(region);
		}
	}
}

// Shown whatever layer is active. roof null previews no roof; undefined ends the preview.
export function previewRoofPlan(document, roof) {
	if (!document) {
		return;
	}
	if (roof === undefined) {
		roofPreviewByRegionId.delete(document.id);
	} else {
		roofPreviewByRegionId.set(document.id, roof);
	}
	redrawRoofPlanOf(document);
}

export function install() {
	Hooks.once('init', () => {
		// the plan sits under the region's measurements, border and controls
		patches.add('foundry.canvas.placeables.Region.prototype._draw', async (wrapped, region, ...args) => {
			const result = await wrapped(...args);
			const plan = new PIXI.Container();
			plan.eventMode = 'none';
			plan.alpha = 0.5;
			region.addChildAt(plan, Math.max(0, region.getChildIndex(region._measurementLines)));
			roofPlanByRegion.set(region, plan);
			drawRoofPlan(region);
			return result;
		});
		// the shapes changed (core refreshes the border when the geometry changes)
		patches.add('foundry.canvas.placeables.Region.prototype._refreshBorder', (wrapped, region, ...args) => {
			const result = wrapped(...args);
			drawRoofPlan(region);
			return result;
		});
		documentChanges.listenToBarrierRegions(barrierDocuments.isDefineBarrier, redrawRoofPlanOf);
		// the plan's faces are cached, so drawing it again is cheap
		const updatePlanVisibility = layer => {
			for (const region of layer.placeables) {
				drawRoofPlan(region);
			}
		};
		Hooks.on('activateRegionLayer', updatePlanVisibility);
		Hooks.on('deactivateRegionLayer', updatePlanVisibility);
		Hooks.on('controlRegion', drawRoofPlan);
	});
}
