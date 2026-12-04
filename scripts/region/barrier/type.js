// documents/barriers.js reads these fields.

import * as barrierDocuments from '../../documents/barriers.js';
import * as roofs from '../../geometry/roof.js';

export function install() {
	Hooks.once('init', () => {
		CONFIG.RegionBehavior.dataModels[barrierDocuments.BARRIER_BEHAVIOR_TYPE] = BarrierRegionBehaviorType;
		CONFIG.RegionBehavior.typeIcons[barrierDocuments.BARRIER_BEHAVIOR_TYPE] = 'fa-solid fa-layer-group';
		CONFIG.RegionBehavior.typeLabels[barrierDocuments.BARRIER_BEHAVIOR_TYPE] = 'f2e-grid-enhancements.general.behavior.barrier.label';
		CONFIG.RegionBehavior.typeHints[barrierDocuments.BARRIER_BEHAVIOR_TYPE] = 'f2e-grid-enhancements.general.behavior.barrier.hint';
	});
}

const wallChoiceLabels = record => Object.fromEntries(Object.entries(record).map(([key, value]) => [value, `WALL.SenseTypes.${key}`]));

export class BarrierRegionBehaviorType extends foundry.data.regionBehaviors.RegionBehaviorType {
	// Labels are core's where it has one (its Define Surface placements and its wall fields), else this module's; the config
	// sheet localizes them.
	static defineSchema() {
		const {fields} = foundry.data;
		const roofLabel = name => `f2e-grid-enhancements.general.behavior.barrier.fields.roof.${name}`;
		const roofChoiceField = (name, initial, values, labelGroup) =>
			new fields.StringField({
				required: true,
				blank: false,
				initial,
				label: roofLabel(name),
				choices: Object.fromEntries(values.map(value => [value, value === 'none' ? 'COMMON.None' : `f2e-grid-enhancements.general.behavior.barrier.${labelGroup}.${value}`]))
			});
		const roofPercentField = (initial, name) => new fields.NumberField({required: true, nullable: false, initial, min: 0, max: 100, step: 1, label: roofLabel(name), hint: roofLabel(`${name}-hint`)});
		const senseField = label => new fields.NumberField({required: true, choices: wallChoiceLabels(CONST.EDGE_SENSE_TYPES), initial: CONST.EDGE_SENSE_TYPES.NORMAL, label});
		const thresholdField = () => new fields.NumberField({required: true, nullable: true, initial: null, positive: true});
		return {
			bottom: new fields.BooleanField({initial: true, label: 'BEHAVIOR.TYPES.defineSurface.PLACEMENTS.bottom.label'}),
			top: new fields.BooleanField({initial: true, label: 'BEHAVIOR.TYPES.defineSurface.PLACEMENTS.top.label'}),
			sides: new fields.BooleanField({initial: true, label: 'f2e-grid-enhancements.general.behavior.barrier.fields.sides'}),
			light: senseField('WALL.FIELDS.light.label'),
			move: new fields.NumberField({
				required: true,
				choices: wallChoiceLabels(CONST.WALL_MOVEMENT_TYPES),
				initial: CONST.WALL_MOVEMENT_TYPES.NORMAL,
				label: 'WALL.FIELDS.move.label'
			}),
			sight: senseField('WALL.FIELDS.sight.label'),
			sound: senseField('WALL.FIELDS.sound.label'),
			direction: new fields.StringField({
				required: true,
				blank: false,
				initial: 'both',
				label: 'WALL.FIELDS.dir.label',
				choices: {
					both: 'f2e-grid-enhancements.general.behavior.barrier.directions.both',
					in: 'f2e-grid-enhancements.general.behavior.barrier.directions.in',
					out: 'f2e-grid-enhancements.general.behavior.barrier.directions.out'
				}
			}),
			threshold: new fields.SchemaField({
				light: thresholdField(),
				sight: thresholdField(),
				sound: thresholdField(),
				attenuation: new fields.BooleanField({label: 'WALL.FIELDS.threshold.attenuation.label'})
			}),
			// the region's top as a roof (geometry/roof.js), rising from its Bottom (flattened below its Top); its sides and any core
			// surfaces on its top follow it
			roof: new fields.SchemaField({
				shape: roofChoiceField('shape', 'none', ['none', ...roofs.ROOF_SHAPES], 'roofs'),
				// manual: the ridge along `direction` (degrees clockwise from east) at `ridge` (percent across, 0 its left side facing the
				// direction), repeated `ridgeCount` times across
				direction: new fields.AngleField({initial: 0, label: 'MEASUREMENT.Direction'}),
				ridge: roofPercentField(50, 'ridge'),
				ridgeCount: new fields.NumberField({required: true, nullable: false, initial: 1, min: 1, max: 50, integer: true, label: roofLabel('ridgeCount'), hint: roofLabel('ridgeCount-hint')}),
				// auto: its ridge ends, gables below and above the hip as deep as `lowerGable` and `upperGable` (percent of the end's
				// depth): 0 and 0 a hip, all of it a gable, some below a jerkinhead, some above a Dutch gable
				lowerGable: roofPercentField(0, 'lowerGable'),
				upperGable: roofPercentField(0, 'upperGable'),
				pitch: new fields.NumberField({required: true, nullable: false, initial: 30, min: 0, max: 89, label: roofLabel('pitch'), hint: roofLabel('pitch-hint')}),
				// off: the region's top, flat or a roof, where it is the floor a source sees, is left out of the source's shape
				// (unexplored); seen from beneath it, the inside shows as ever (perception/floors/). Any enabled Define Barrier on the
				// region with it off hides the top (regionTopShown)
				show: new fields.BooleanField({initial: true, label: roofLabel('show'), hint: roofLabel('show-hint')})
			})
		};
	}
}
