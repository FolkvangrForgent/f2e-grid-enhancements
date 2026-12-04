// A checkbox for a scene flag at the top of the scene config's Levels tab, which is drawn again whenever the levels change.
// Null when the tab is not there or already has it.
export function addLevelsTabCheckbox(sheet, element, flag) {
	const tab = element.querySelector('.tab[data-tab="levels"]');
	const name = `flags.f2e-grid-enhancements.${flag}`;
	if (!tab || tab.querySelector(`[name="${name}"]`)) {
		return null;
	}
	const field = new foundry.data.fields.BooleanField({
		label: `f2e-grid-enhancements.general.scene.${flag}`,
		hint: `f2e-grid-enhancements.general.scene.${flag}-hint`
	});
	const group = field.toFormGroup({localize: true}, {name, value: !!sheet.document.getFlag('f2e-grid-enhancements', flag)});
	tab.querySelector('fieldset')?.after(group);
	return group;
}
