import * as constants from './constants.js';
import * as walls from './documents/wall.js';

export function install() {
	Hooks.on('renderWallConfig', addWallElevationFields);
}

function createWallElevationGroup(wallConfig, end, unbounded, placeholder) {
	const field = new foundry.data.fields.ExtendedNumberField({
		nullable: true,
		initial: null,
		extension: unbounded,
		label: game.i18n.localize(`REGION.FIELDS.elevation.${end}.label`)
	});
	const group = field.toFormGroup(
		{},
		{
			name: `flags.f2e-grid-enhancements.${end}-elevation`,
			value: wallConfig.document.getFlag(constants.MODULE_ID, `${end}-elevation`) ?? null,
			placeholder
		}
	);
	const enabledCheckbox = document.createElement('input');
	enabledCheckbox.type = 'checkbox';
	enabledCheckbox.name = `flags.f2e-grid-enhancements.${end}-enabled`;
	enabledCheckbox.checked = !!wallConfig.document.getFlag(constants.MODULE_ID, `${end}-enabled`);
	enabledCheckbox.title = game.i18n.localize('BEHAVIOR.TYPES.adjustDarknessLevel.MODES.OVERRIDE.label');
	const elevationInput = group.querySelector(`[name="flags.f2e-grid-enhancements.${end}-elevation"]`);
	const syncInputState = () => {
		elevationInput.readOnly = !enabledCheckbox.checked;
		elevationInput.style.opacity = enabledCheckbox.checked ? '' : '0.5';
	};
	enabledCheckbox.addEventListener('change', syncInputState);
	elevationInput.addEventListener('focus', () => {
		enabledCheckbox.checked = true;
		syncInputState();
	});
	group.querySelector('.form-fields').prepend(enabledCheckbox);
	syncInputState();
	return group;
}

function addWallElevationFields(wallConfig, element) {
	if (element.querySelector('.f2e-grid-enhancements')) {
		return;
	}
	const fieldset = document.createElement('fieldset');
	fieldset.className = constants.MODULE_ID;
	fieldset.innerHTML = `<legend>${game.i18n.localize('f2e-grid-enhancements.general.wall.elevation')}</legend>`;
	fieldset.append(createWallElevationGroup(wallConfig, 'top', Infinity, '∞'), createWallElevationGroup(wallConfig, 'bottom', -Infinity, '-∞'));
	addElevationsHint(wallConfig, element, fieldset);
	const footer = element.querySelector('footer.form-footer');
	if (footer) {
		footer.before(fieldset);
	} else {
		element.querySelector('form')?.append(fieldset);
	}
}

const formatElevation = elevation => (elevation === Infinity ? '∞' : elevation === -Infinity ? '-∞' : String(Math.round(elevation * 100) / 100));

// The elevation range the wall has on each of its levels where it has one (every level, with the one range it has on all of them, when it
// lists none), as the raycast works it out (documents/wall.js, crate/scene-upload.js), following the window's fields as edited.
function addElevationsHint(wallConfig, element, fieldset) {
	const scene = wallConfig.document.parent;
	const hint = document.createElement('p');
	hint.className = 'hint';
	fieldset.append(hint);
	const overrideFromForm = end => {
		const enabled = fieldset.querySelector(`[name="flags.f2e-grid-enhancements.${end}-enabled"]`)?.checked;
		const value = fieldset.querySelector(`[name="flags.f2e-grid-enhancements.${end}-elevation"]`)?.value;
		// an empty field is saved as no value
		return walls.elevationOverride(end, enabled, value === '' ? null : value);
	};
	const update = () => {
		const bottom = overrideFromForm('bottom');
		const top = overrideFromForm('top');
		const selected = element.querySelector('[name="levels"]')?.value ?? [...wallConfig.document.levels];
		// a wall on no levels has one range, from the overrides alone, on every level
		const isOnEveryLevel = !selected.length;
		const rangeOn = level => walls.wallElevationRange(bottom, top, isOnEveryLevel ? null : level);
		const levels = (isOnEveryLevel ? [...scene.levels.keys()] : selected)
			.map(id => scene.levels.get(id))
			.filter(level => level && rangeOn(level).top > rangeOn(level).bottom)
			.sort((first, second) => (first.elevation.bottom ?? -Infinity) - (second.elevation.bottom ?? -Infinity));
		const range = level => {
			const {bottom: from, top: to} = rangeOn(level);
			return `${level.name}: [${formatElevation(from)}, ${formatElevation(to)}]`;
		};
		hint.textContent = levels.map(range).join(' · ');
		hint.hidden = !hint.textContent;
	};
	element.addEventListener('input', update);
	element.addEventListener('change', update);
	update();
}
