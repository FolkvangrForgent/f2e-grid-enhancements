import {CORE_ROTATION_SNAP_DEGREES, coneSnapDegrees, isFreeRotation} from '../../region/cone.js';

export function templateSnappingMode(wrapped, region) {
	const {CENTER, EDGE_MIDPOINT, VERTEX} = CONST.GRID_SNAPPING_MODES;
	switch (region.areaShape) {
		case 'point':
			return CENTER;
		case 'emanation':
			return CENTER | VERTEX;
		case 'burst':
			return VERTEX;
		case 'cone':
			return CENTER | EDGE_MIDPOINT | VERTEX;
		case 'line':
			return EDGE_MIDPOINT | VERTEX;
		default:
			return wrapped();
	}
}

function isAimable(type) {
	return type === 'cone' || type === 'line';
}

function rotationSnapDegrees(type, grid) {
	return type === 'cone' ? (coneSnapDegrees(grid) ?? CORE_ROTATION_SNAP_DEGREES) : CORE_ROTATION_SNAP_DEGREES;
}

// pf2e's own placeRegion override sets these placement options for chat templates (on square grids only), so for those the
// core method is called directly. The cone template angle and mouse wheel snapping are applied by region/cone.js, which
// wraps the core placeRegion.
export function placeChatTemplate(wrapped, layer, data, options = {}) {
	if (!data.displayMeasurements || data.highlightMode !== 'coverage') return wrapped(data, options);
	const placementOptions = {...options};
	const placement = {isAiming: false};
	placementOptions.onMove = function (...args) {
		const {event, position, preview, shape, snap, document} = args[0];
		if (placement.isAiming && isAimable(shape.type)) {
			const angle = rotationSnapDegrees(shape.type, document.parent.grid);
			const rotation = Math.toDegrees(Math.atan2(position.y - shape.y, position.x - shape.x));
			shape.updateSource({rotation: isFreeRotation(event, angle) ? rotation : rotation.toNearest(angle)});
			return false;
		}
		if (snap) {
			const {x, y} = document.parent.grid.getSnappedPoint(position, {mode: preview.snappingMode});
			position.x = x;
			position.y = y;
		}
		return typeof options.onMove === 'function' ? options.onMove.apply(this, args) : undefined;
	};
	placementOptions.preConfirm = function (...args) {
		const {event, shape} = args[0];
		if (!placement.isAiming && isAimable(shape.type) && !event.shiftKey) {
			placement.isAiming = true;
			return false;
		}
		return typeof options.preConfirm === 'function' ? options.preConfirm.apply(this, args) : undefined;
	};
	placementOptions.preSkip = function (...args) {
		if (placement.isAiming) {
			placement.isAiming = false;
			return false;
		}
		return typeof options.preSkip === 'function' ? options.preSkip.apply(this, args) : undefined;
	};
	return foundry.canvas.layers.RegionLayer.prototype.placeRegion.call(layer, data, placementOptions);
}

// pf2e's override snaps template cones to 45 degrees on square grids. Core's drag already snaps the rotation through
// _getSnappedRotation (the cone snapping setting, see region/cone.js) and skips snapping with Shift, so it is used instead.
export function snapTemplateRotation(wrapped, layer, event) {
	if (!layer.templateMode) return wrapped(event);
	return foundry.canvas.layers.RegionLayer.prototype._onDragLeftMove.call(layer, event);
}
