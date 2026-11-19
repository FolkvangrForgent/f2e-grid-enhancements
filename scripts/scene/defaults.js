// A new scene takes the general settings' grid type and first level (its name and elevations) unless it was made with its own.
import * as setting from '../foundry/setting.js';

export function install() {
	Hooks.once('init', registerNewSceneSettings);
	Hooks.on('preCreateScene', applySceneDefaults);
}

function registerNewSceneSettings() {
	setting.register(
		'general.scene.grid-type',
		new foundry.data.fields.NumberField({
			required: true,
			persisted: true,
			nullable: false,
			initial: CONST.GRID_TYPES.SQUARE,
			integer: true,
			choices: {
				[CONST.GRID_TYPES.GRIDLESS]: 'f2e-grid-enhancements.setting.general.scene.grid-type.choices.gridless',
				[CONST.GRID_TYPES.SQUARE]: 'f2e-grid-enhancements.setting.general.scene.grid-type.choices.square',
				[CONST.GRID_TYPES.HEXODDR]: 'f2e-grid-enhancements.setting.general.scene.grid-type.choices.hex-odd-r',
				[CONST.GRID_TYPES.HEXEVENR]: 'f2e-grid-enhancements.setting.general.scene.grid-type.choices.hex-even-r',
				[CONST.GRID_TYPES.HEXODDQ]: 'f2e-grid-enhancements.setting.general.scene.grid-type.choices.hex-odd-q',
				[CONST.GRID_TYPES.HEXEVENQ]: 'f2e-grid-enhancements.setting.general.scene.grid-type.choices.hex-even-q'
			}
		}),
		{hint: ''}
	);
	setting.register(
		'general.scene.level-name',
		new foundry.data.fields.StringField({
			required: true,
			persisted: true,
			nullable: true,
			initial: null
		}),
		// core's name for a new scene's first level: Level.defaultName is the document's label
		{hint: '', placeholder: () => game.i18n.localize(foundry.documents.Level.metadata.label)}
	);
	setting.register(
		'general.scene.level-top-elevation',
		new foundry.data.fields.ExtendedNumberField({
			required: true,
			persisted: true,
			nullable: true,
			initial: null,
			integer: false,
			extension: Infinity
		}),
		{hint: ''}
	);
	setting.register(
		'general.scene.level-bottom-elevation',
		new foundry.data.fields.ExtendedNumberField({
			required: true,
			persisted: true,
			nullable: true,
			initial: 0,
			integer: false,
			extension: -Infinity
		}),
		{hint: ''}
	);
}

function applySceneDefaults(scene, data, options, userId) {
	if (game.user.id !== userId) return;
	const updates = {};
	if (data.grid?.type === undefined) {
		updates['grid.type'] = setting.get('general.scene.grid-type');
	}
	if (!data.levels?.length) {
		const elevation = {
			bottom: setting.get('general.scene.level-bottom-elevation'),
			top: setting.get('general.scene.level-top-elevation')
		};
		const existingLevels = scene.toObject().levels ?? [];
		// core gives a new scene its first level (Scene#_preCreate) before this hook, named Level.defaultName
		const name = setting.get('general.scene.level-name') || null;
		if (existingLevels.length) {
			updates.levels = existingLevels.map((level, index) => (index === 0 ? {...level, name: name ?? level.name, elevation: {...level.elevation, ...elevation}} : level));
		} else {
			updates.levels = [
				{
					_id: foundry.utils.randomID(),
					name: name ?? foundry.documents.Level.defaultName({parent: scene}),
					elevation
				}
			];
		}
	}
	if (!foundry.utils.isEmpty(updates)) {
		scene.updateSource(updates);
	}
}
