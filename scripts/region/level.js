// The Create Shape from Levels button: a level's image traced into shapes (trace.js), so a barrier can make it restrict what
// core's image only hides.
import * as traces from './trace.js';

const LAYERS = ['background', 'foreground'];
const key = name => `f2e-grid-enhancements.general.region.levels.${name}`;
const localize = name => game.i18n.localize(key(name));

export function install() {
	Hooks.on('renderRegionConfig', addCreateFromLevelsButton);
}

function addCreateFromLevelsButton(sheet, element) {
	if (!game.user.isGM || !sheet.isEditable) {
		return;
	}
	traces.addShapesButton(element, {
		className: 'f2e-grid-enhancements-shapes-from f2e-grid-enhancements-from-levels',
		label: localize('create'),
		icon: 'fa-layer-group',
		onClick: event => createShapesFromLevels(sheet, event)
	});
}

// The levels with an image, and the layers each has one on.
function levelsWithImages(scene) {
	return scene.levels.sorted.map(level => ({level, layers: LAYERS.filter(layer => level[layer]?.src)})).filter(({layers}) => layers.length);
}

async function createShapesFromLevels(sheet, event) {
	event.preventDefault();
	event.stopPropagation();
	if (!canvas.ready || event.detail > 1) {
		return;
	}
	const scene = sheet.document.parent;
	const choices = levelsWithImages(scene);
	if (!choices.length) {
		ui.notifications.error(key('none'), {localize: true});
		return;
	}
	// the viewed level first, if it has an image
	const initial = choices.find(({level}) => level === canvas.level) ?? choices[0];
	const thresholdOf = (levelId, layer) => scene.levels.get(levelId)?.[layer]?.alphaThreshold ?? 0.75;
	const leadingGroups = [
		traces.formGroup(
			localize('level'),
			`<select name="level">${choices.map(({level}) => `<option value="${level.id}" ${level === initial.level ? 'selected' : ''}>${foundry.utils.escapeHTML(level.name)}</option>`).join('')}</select>`
		),
		traces.formGroup(localize('image'), `<select name="layer">${LAYERS.map(layer => `<option value="${layer}">${localize(layer)}</option>`).join('')}</select>`)
	].join('');
	// the layers the chosen level has an image on, and its threshold for the chosen one
	const render = element => {
		const levelSelect = element.querySelector('[name="level"]');
		const layerSelect = element.querySelector('[name="layer"]');
		const threshold = element.querySelector('[name="threshold"]');
		const update = ({isLevelChanged}) => {
			const {layers} = choices.find(({level}) => level.id === levelSelect.value);
			for (const option of layerSelect.options) {
				option.disabled = !layers.includes(option.value);
			}
			if (!layers.includes(layerSelect.value)) {
				layerSelect.value = layers[0];
			}
			if (isLevelChanged !== undefined) {
				threshold.value = thresholdOf(levelSelect.value, layerSelect.value);
			}
		};
		levelSelect.addEventListener('change', () => update({isLevelChanged: true}));
		layerSelect.addEventListener('change', () => update({isLevelChanged: false}));
		update({});
	};
	// null when the level has no image on the layer or it cannot be loaded
	const shapesFor = async options => {
		const level = scene.levels.get(options.level);
		const src = level?.[options.layer]?.src;
		const texture = src ? await foundry.canvas.loadTexture(src) : null;
		return texture ? withLevelImage(level, texture, image => traces.imageShapes(image, options)) : null;
	};
	const options = await traces.askTracingOptions({
		title: key('create'),
		icon: 'fa-solid fa-layer-group',
		threshold: thresholdOf(initial.level.id, initial.layers[0]),
		thresholdHint: localize('threshold-hint'),
		leadingGroups,
		render,
		scene,
		shapesFor
	});
	if (!options) {
		return;
	}
	const shapes = await shapesFor(options);
	if (!shapes?.length) {
		ui.notifications.warn(key('empty'), {localize: true});
		return;
	}
	await traces.addShapes(sheet, event, shapes);
}

// The level's image placed as core places it (PrimaryCanvasGroup's level textures): the level textures' anchor, offset,
// rotation, fit and scale, in the scene rectangle.
function withLevelImage(level, texture, use) {
	const mesh = new foundry.canvas.primary.PrimarySpriteMesh({texture});
	try {
		const config = level.textures;
		const rectangle = canvas.dimensions.sceneRect;
		mesh.anchor.set(config.anchorX, config.anchorY);
		mesh.position.set(rectangle.center.x + config.offsetX, rectangle.center.y + config.offsetY);
		mesh.angle = config.rotation;
		mesh.resize(rectangle.width, rectangle.height, config);
		mesh.transform.updateLocalTransform();
		// the primary group draws in scene coordinates
		return use({texture, anchor: mesh.anchor, transform: mesh.transform.localTransform});
	} finally {
		mesh.destroy();
	}
}
