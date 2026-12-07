import * as cones from '../../region/cone.js';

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

// pf2e's placeRegion override sets these options for chat templates on square grids only, so core's is called directly;
// region/cone.js applies the cone angle and wheel snapping.
export function placeChatTemplate(wrapped, layer, data, options = {}) {
	if (!data.displayMeasurements || data.highlightMode !== 'coverage') {
		return wrapped(data, options);
	}
	const placementOptions = {...options};
	const placement = {isAiming: false};
	placementOptions.onMove = function (...args) {
		const {event, position, preview, shape, snap, document} = args[0];
		if (placement.isAiming && isAimable(shape.type)) {
			const angle = shape.type === 'cone' ? (cones.coneSnapDegrees(document.parent.grid) ?? cones.CORE_ROTATION_SNAP_DEGREES) : cones.CORE_ROTATION_SNAP_DEGREES;
			const rotation = Math.toDegrees(Math.atan2(position.y - shape.y, position.x - shape.x));
			shape.updateSource({rotation: cones.isFreeRotation(event, angle) ? rotation : rotation.toNearest(angle)});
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

// Replaces pf2e's 45-degree square-grid snapping with core's drag, which follows the cone snapping setting.
export function snapTemplateRotation(wrapped, layer, event) {
	if (!layer.templateMode) {
		return wrapped(event);
	}
	return foundry.canvas.layers.RegionLayer.prototype._onDragLeftMove.call(layer, event);
}
