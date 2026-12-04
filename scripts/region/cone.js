// Cone template angle and rotation snapping for any system, per grid type. A cone counts as a template when its region displays
// measurements (core's template mode creates them so). A blank setting falls back to the defaults this module's own system
// integration sets (system/f2e/index.js calls configureSystemConeDefaults; it is not part of the public API), and without those to
// what core and the system already do.
import * as grids from '../documents/grid.js';
import * as patches from '../foundry/patch.js';
import * as settings from '../foundry/setting.js';

const systemConeDefaults = {placedAngle: null, angleByGrid: {}, snapDegreesByGrid: {}};

// placedAngle: the angle the system's own code gives the cone templates it places (from chat cards, for example); only cones
// with that angle are given the template angle, so a cone placed with a deliberate angle keeps it. Without it, the angle core's
// template mode uses (CONFIG.Region.templateModeConfig.coneAngle) is taken to be the system's.
export function configureSystemConeDefaults({placedAngle = null, angleByGrid = {}, snapDegreesByGrid = {}} = {}) {
	Object.assign(systemConeDefaults, {placedAngle, angleByGrid, snapDegreesByGrid});
	refreshConeTool();
}

// ClientShapeData.#ROTATION_SNAPPING_INTERVAL, which core keeps private
export const CORE_ROTATION_SNAP_DEGREES = 5;

// What a blank setting gives, shown as the setting's placeholder. Without a system default, the template mode cone tool uses
// core's template mode angle and rotation snaps to core's interval.
function blankConeTemplateAngle(gridName) {
	return systemConeDefaults.angleByGrid[gridName] ?? CONFIG.Region.templateModeConfig.coneAngle;
}

function blankConeSnapDegrees(gridName) {
	return systemConeDefaults.snapDegreesByGrid[gridName] ?? CORE_ROTATION_SNAP_DEGREES;
}

// ConeShapeData.validateJoint rejects wider flat and semicircle cones: their outlines cannot close past these angles
const MAX_CONE_ANGLE_BY_CURVATURE = {flat: 90, semicircle: 180, round: 360};
// ConeShapeData's initial curvature
const DEFAULT_CONE_CURVATURE = 'round';

export function coneTemplateAngle(grid, curvature = DEFAULT_CONE_CURVATURE) {
	const gridName = grids.gridString(grid);
	const angle = settings.get(`general.${gridName}.cone-template-angle`) ?? systemConeDefaults.angleByGrid[gridName] ?? null;
	if (angle === null) {
		return null;
	}
	return Math.min(angle, MAX_CONE_ANGLE_BY_CURVATURE[curvature] ?? MAX_CONE_ANGLE_BY_CURVATURE[DEFAULT_CONE_CURVATURE]);
}

// null leaves core's snapping in place; 0 turns snapping off
export function coneSnapDegrees(grid) {
	const gridName = grids.gridString(grid);
	return settings.get(`general.${gridName}.cone-snapping-angle`) ?? systemConeDefaults.snapDegreesByGrid[gridName] ?? null;
}

// Shift skips rotation snapping, as in core
export function isFreeRotation(event, snapDegrees) {
	return event.shiftKey || !snapDegrees;
}

function refreshConeTool() {
	if (canvas?.ready) {
		ui.controls.render({reset: true});
	}
}

function systemPlacedConeAngle() {
	return systemConeDefaults.placedAngle ?? CONFIG.Region.templateModeConfig.coneAngle;
}

export function install() {
	Hooks.once('init', () => {
		registerConeSettings();
		for (const gridName of ['hex', 'square', 'gridless']) {
			settings.listen(`general.${gridName}.cone-template-angle`, refreshConeTool);
		}
		patches.add('foundry.canvas.layers.RegionLayer.prototype.placeRegion', applyConeSettingsToPlacement);
		patches.add('foundry.data.ConeShapeData.prototype._getSnappedRotation', snapTemplateConeRotation);
	});
	Hooks.on('getSceneControlButtons', setTemplateConeToolAngle);
}

// Number fields, not AngleFields: an AngleField normalizes a blank entry to 0 rather than keeping it null. A blank setting
// means the default (the system's, else core's), shown as the field's placeholder.
function registerConeSettings() {
	settings.register(
		'general.hex.cone-template-angle',
		new foundry.data.fields.NumberField({
			required: true,
			persisted: true,
			nullable: true,
			initial: null,
			min: 1,
			max: 360
		}),
		{hint: '', placeholder: () => blankConeTemplateAngle('hex')}
	);
	settings.register(
		'general.hex.cone-snapping-angle',
		new foundry.data.fields.NumberField({
			required: true,
			persisted: true,
			nullable: true,
			initial: null,
			min: 0,
			max: 180
		}),
		{hint: '', placeholder: () => blankConeSnapDegrees('hex')}
	);
	settings.register(
		'general.square.cone-template-angle',
		new foundry.data.fields.NumberField({
			required: true,
			persisted: true,
			nullable: true,
			initial: null,
			min: 1,
			max: 360
		}),
		{hint: '', placeholder: () => blankConeTemplateAngle('square')}
	);
	settings.register(
		'general.square.cone-snapping-angle',
		new foundry.data.fields.NumberField({
			required: true,
			persisted: true,
			nullable: true,
			initial: null,
			min: 0,
			max: 180
		}),
		{hint: '', placeholder: () => blankConeSnapDegrees('square')}
	);
	settings.register(
		'general.gridless.cone-template-angle',
		new foundry.data.fields.NumberField({
			required: true,
			persisted: true,
			nullable: true,
			initial: null,
			min: 1,
			max: 360
		}),
		{hint: '', placeholder: () => blankConeTemplateAngle('gridless')}
	);
	settings.register(
		'general.gridless.cone-snapping-angle',
		new foundry.data.fields.NumberField({
			required: true,
			persisted: true,
			nullable: true,
			initial: null,
			min: 0,
			max: 180
		}),
		{hint: '', placeholder: () => blankConeSnapDegrees('gridless')}
	);
}

// Core builds the template mode cone tool from CONFIG.Region.templateModeConfig.coneAngle for every grid type; the plain
// region cone tool is left as core makes it.
function setTemplateConeToolAngle(controls) {
	const coneTool = controls?.regions?.tools?.cone;
	if (!canvas?.ready || !canvas.regions?.templateMode || !coneTool?.shapeData) {
		return;
	}
	const angle = coneTemplateAngle(canvas.grid, coneTool.shapeData.curvature);
	if (angle !== null) {
		coneTool.shapeData.angle = angle;
	}
}

function applyConeSettingsToPlacement(wrapped, layer, data, options = {}) {
	if (!data?.displayMeasurements || !Array.isArray(data.shapes)) {
		return wrapped(data, options);
	}
	const placedAngle = systemPlacedConeAngle();
	const shapes = data.shapes.map(shape => {
		if (shape.type !== 'cone' || shape.angle !== placedAngle) {
			return shape;
		}
		const templateAngle = coneTemplateAngle(canvas.grid, shape.curvature);
		return templateAngle === null ? shape : {...shape, angle: templateAngle};
	});
	return wrapped({...data, shapes}, {...options, onRotate: snapConeWheelRotation(options.onRotate)});
}

// Core turns a placed shape 5 degrees per wheel step (15 with Shift) unless onRotate returns false; Shift is left to core.
function snapConeWheelRotation(callerOnRotate) {
	return function (args) {
		if (typeof callerOnRotate === 'function' && callerOnRotate.call(this, args) === false) {
			return false;
		}
		const {event, shape} = args;
		const snapDegrees = coneSnapDegrees(canvas.grid);
		if (shape.type !== 'cone' || snapDegrees === null || isFreeRotation(event, snapDegrees)) {
			return undefined;
		}
		const snappedRotation = (shape.rotation + snapDegrees * Math.sign(event.delta)).toNearest(snapDegrees);
		shape.rotate(snappedRotation - shape.rotation);
		return false;
	};
}

// Core snaps a cone's rotation to 5 degrees while it is drawn or its rotation handle is dragged (Shift skips snapping).
function snapTemplateConeRotation(wrapped, cone, rotation) {
	const region = cone.parent;
	if (!region?.displayMeasurements) {
		return wrapped(rotation);
	}
	const snapDegrees = coneSnapDegrees(region.parent?.grid ?? canvas.grid);
	if (snapDegrees === null) {
		return wrapped(rotation);
	}
	return snapDegrees === 0 ? rotation : rotation.toNearest(snapDegrees);
}
