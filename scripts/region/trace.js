// Tracing an image's opaque area into region shapes, for the Shapes tab's buttons that make shapes from images (tile.js,
// level.js). The image is checked at a resolution relative to the grid (so a larger image gets more samples, the pixels of a
// scaled copy) or at every pixel; smoothing is measured in samples, so it means the same whatever the grid size or the image's
// resolution. Transparent areas inside are kept as holes, and pieces and holes smaller than a few samples (specks from
// sampling) are left out. At an opacity threshold of 0 an image gives its whole rectangle.
import * as clippers from '../geometry/clipper.js';
import * as simplify from '../geometry/simplify.js';
import * as flatten from './flatten.js';

// full checks every pixel of the image.
const SAMPLES_PER_SPACE = {low: 16 * 16, medium: 32 * 32, high: 64 * 64};
export const RESOLUTIONS = [...Object.keys(SAMPLES_PER_SPACE), 'full'];
// So a huge image stays quick to trace (high keeps its 64 x 64 per space up to about 64 x 64 spaces).
const MAXIMUM_SAMPLES = 4096 * 4096;
// Smaller pieces and holes are specks from sampling.
const SPECK_SAMPLES = 2 * 2;

// The image as drawn: its texture, its anchor (in texture fractions) and the transform from texture pixels (taken from the
// anchor) into the scene.
export const imageOf = mesh => ({texture: mesh.texture, anchor: mesh.anchor, transform: mesh.canvasTransform});

const sceneAreaPerPixel = transform => Math.abs(transform.a * transform.d - transform.b * transform.c);
const sourceImagePixelCount = texture => texture.width * texture.height * texture.resolution ** 2;

// Never above the image's own pixels.
function textureScaleForTracing({texture, transform}, resolution) {
	if (!(resolution in SAMPLES_PER_SPACE)) {
		return 1;
	}
	const spaces = (texture.width * texture.height * sceneAreaPerPixel(transform)) / canvas.dimensions.size ** 2 || 0;
	const samples = Math.min(spaces * SAMPLES_PER_SPACE[resolution], MAXIMUM_SAMPLES);
	return Math.min(1, Math.sqrt(samples / sourceImagePixelCount(texture)));
}

const toScene = ({anchor, texture, transform}, x, y) => transform.apply({x: x - anchor.x * texture.width, y: y - anchor.y * texture.height});

// The image's whole rectangle, as a polygon.
export function rectangleShape(image) {
	const {width, height} = image.texture;
	const corners = [
		[0, 0],
		[width, 0],
		[width, height],
		[0, height]
	].map(([x, y]) => toScene(image, x, y));
	return {type: 'polygon', points: corners.flatMap(({x, y}) => [x, y]), hole: false};
}

// Its opaque area as shapes, or its rectangle at a threshold of 0; null when the texture cannot be read. The alpha grid core
// uses for hit-testing is traced into outlines, smoothed, mapped into the scene through the image's transform (so mirroring,
// scaling, fitting and rotation apply), and unioned.
export function imageShapes(image, {threshold, resolution, smoothing}) {
	const {texture, transform} = image;
	if (!texture?.valid) {
		return null;
	}
	if (!(threshold > 0)) {
		return [rectangleShape(image)];
	}
	const alpha = foundry.canvas.TextureLoader.getTextureAlphaData(texture, textureScaleForTracing(image, resolution));
	if (!alpha?.data.length) {
		return [];
	}
	const columns = alpha.maxX - alpha.minX;
	const rows = alpha.maxY - alpha.minY;
	const minimumAlpha = Math.ceil(threshold * 255);
	const loops = traceAlphaLoops(alpha.data, columns, rows, value => value >= minimumAlpha);
	// texture pixels per alpha sample, and the scene area of one sample
	const sampleX = texture.width / alpha.width;
	const sampleY = texture.height / alpha.height;
	const sampleArea = sampleX * sampleY * sceneAreaPerPixel(transform);
	const paths = loops.map(loop =>
		clippers.toClipperPath(
			simplifyLoop(loop, smoothing).flatMap(([column, row]) => {
				const point = toScene(image, (column + alpha.minX) * sampleX, (row + alpha.minY) * sampleY);
				return [point.x, point.y];
			})
		)
	);
	const tree = clippers.clip(paths, [], ClipperLib.ClipType.ctUnion, new ClipperLib.PolyTree());
	return flatten.polyTreeShapes(tree, {minimumArea: SPECK_SAMPLES * sampleArea});
}

// The tracing options last chosen, offered again next time.
let lastChosenOptions = null;

const optionKey = key => `f2e-grid-enhancements.general.region.tiles.options.${key}`;
const localizeOption = key => game.i18n.localize(optionKey(key));

export const formGroup = (label, input, hint) => `<div class="form-group"><label>${label}</label><div class="form-fields">${input}</div>${hint ? `<p class="hint">${hint}</p>` : ''}</div>`;

// Asks for the resolution, smoothing and threshold, after any groups of its own (leadingGroups, HTML); null when cancelled.
// render: called with the dialog's element once shown.
export async function askTracingOptions({title, icon, threshold, thresholdHint, leadingGroups = '', render}) {
	const defaults = {resolution: 'medium', smoothing: 1, ...lastChosenOptions, threshold};
	const content = [
		leadingGroups,
		formGroup(
			localizeOption('resolution'),
			`<select name="resolution">${RESOLUTIONS.map(resolution => `<option value="${resolution}" ${resolution === defaults.resolution ? 'selected' : ''}>${localizeOption(`resolution-${resolution}`)}</option>`).join('')}</select>`
		),
		formGroup(localizeOption('smoothing'), `<input type="number" name="smoothing" value="${defaults.smoothing}" min="0" step="0.5">`, localizeOption('smoothing-hint')),
		formGroup(
			game.i18n.localize('TILE.FIELDS.texture.alphaThreshold.label'),
			`<range-picker name="threshold" value="${defaults.threshold}" min="0" max="1" step="0.01" data-dtype="Number"></range-picker>`,
			thresholdHint
		)
	].join('');
	const options = await foundry.applications.api.DialogV2.input({
		window: {title, icon},
		content,
		ok: {label: optionKey('create'), icon: 'fa-solid fa-circle-plus'},
		render: render ? (event, dialog) => render(dialog.element) : undefined
	});
	if (options) {
		lastChosenOptions = {resolution: options.resolution, smoothing: options.smoothing};
	}
	return options;
}

// Adds the shapes to the region, with the window's unsaved changes, as core does.
export async function addShapes(sheet, event, shapes) {
	const form = sheet.element;
	const submitData = sheet._prepareSubmitData(event, form, new foundry.applications.ux.FormDataExtended(form), {
		shapes: [...sheet.document._source.shapes, ...shapes]
	});
	await sheet.document.update(submitData);
}

// The Shapes tab's button, after the walls button and any added before it.
export function addShapesButton(element, {className, label, icon, onClick}) {
	const controls = element.querySelector('section[data-tab="shapes"] > header .region-element-controls');
	if (!controls || controls.querySelector(`.${className}`)) {
		return;
	}
	const button = document.createElement('button');
	button.type = 'button';
	button.className = `ui-control create-from-walls fa-stack ${className}`;
	button.dataset.tooltip = '';
	button.ariaLabel = label;
	button.innerHTML = `<i class="fa-solid ${icon} fa-stack-2x" inert></i><i class="fa-duotone fa-circle-plus fa-stack-1x plus" inert></i>`;
	button.addEventListener('click', onClick);
	const before = [...controls.querySelectorAll('[data-action="shapeCreateFromWalls"], .f2e-grid-enhancements-shapes-from')].at(-1);
	if (before) {
		before.after(button);
	} else {
		controls.prepend(button);
	}
}

// Closed loops of [column, row] corners. Each solid sample's sides facing a non-solid one are joined into loops going clockwise around the solid area (on screen, y
// down), so holes go the other way. Where two pieces touch at only a corner, the walk turns right, keeping them apart.
function traceAlphaLoops(data, columns, rows, isSolid) {
	const isSolidSample = (column, row) => column >= 0 && row >= 0 && column < columns && row < rows && isSolid(data[row * columns + column]);
	const cornerKey = (x, y) => y * (columns + 1) + x;
	const outgoingSidesByCorner = new Map();
	const addSide = (x0, y0, x1, y1) => {
		const start = cornerKey(x0, y0);
		let sides = outgoingSidesByCorner.get(start);
		if (!sides) {
			outgoingSidesByCorner.set(start, (sides = []));
		}
		sides.push({x0, y0, x1, y1});
	};
	for (let row = 0; row < rows; row++) {
		for (let column = 0; column < columns; column++) {
			if (!isSolidSample(column, row)) {
				continue;
			}
			if (!isSolidSample(column, row - 1)) {
				addSide(column, row, column + 1, row);
			}
			if (!isSolidSample(column + 1, row)) {
				addSide(column + 1, row, column + 1, row + 1);
			}
			if (!isSolidSample(column, row + 1)) {
				addSide(column + 1, row + 1, column, row + 1);
			}
			if (!isSolidSample(column - 1, row)) {
				addSide(column, row + 1, column, row);
			}
		}
	}
	const removeSide = (start, side) => {
		const sides = outgoingSidesByCorner.get(start);
		sides.splice(sides.indexOf(side), 1);
		if (!sides.length) {
			outgoingSidesByCorner.delete(start);
		}
	};
	const loops = [];
	while (outgoingSidesByCorner.size) {
		const [startKey, startSides] = outgoingSidesByCorner.entries().next().value;
		let side = startSides[0];
		const loop = [];
		for (;;) {
			loop.push([side.x0, side.y0]);
			removeSide(cornerKey(side.x0, side.y0), side);
			const endKey = cornerKey(side.x1, side.y1);
			if (endKey === startKey) {
				break;
			}
			const next = outgoingSidesByCorner.get(endKey);
			if (!next) {
				break;
			}
			// a right turn first, then straight on, then left
			const dx = side.x1 - side.x0;
			const dy = side.y1 - side.y0;
			const turnPreference = candidate => {
				const candidateX = candidate.x1 - candidate.x0;
				const candidateY = candidate.y1 - candidate.y0;
				return candidateX === -dy && candidateY === dx ? 0 : candidateX === dx && candidateY === dy ? 1 : 2;
			};
			side = next.reduce((best, candidate) => (turnPreference(candidate) < turnPreference(best) ? candidate : best));
		}
		if (loop.length >= 3) {
			loops.push(loop);
		}
	}
	return loops;
}

// Douglas-Peucker (geometry/simplify.js); collinear points are always dropped.
function simplifyLoop(points, tolerance) {
	if (points.length < 4) {
		return points;
	}
	// split at the first point and the point farthest from it, and simplify both halves
	let farthest = 0;
	let farthestDistance = -1;
	for (let index = 1; index < points.length; index++) {
		const distance = (points[index][0] - points[0][0]) ** 2 + (points[index][1] - points[0][1]) ** 2;
		if (distance > farthestDistance) {
			farthestDistance = distance;
			farthest = index;
		}
	}
	const kept = simplify.ringCornersKept(points, tolerance, 0, farthest);
	return points.filter((point, index) => kept.has(index));
}
