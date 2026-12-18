import * as tokenDocuments from './documents/token.js';
import * as patches from './foundry/patch.js';
import * as settings from './foundry/setting.js';

const SHAPE_NAMES_BY_VALUE = foundry.utils.invertObject(CONST.TOKEN_SHAPES);

export function install() {
	Hooks.once('init', () => {
		registerTokenShapeSettings();
		patches.add('CONFIG.Token.documentClass.prototype._initializeSource', fillTokenShape);
	});
	Hooks.on('renderTokenHUD', addAlternateShapeButton);
}

const shapeChoices = names => Object.fromEntries(names.map(name => [CONST.TOKEN_SHAPES[name], `TOKEN.SHAPES.${name}.label`]));

// The shapes each grid tells apart, and the one core gives a token without a shape: square grids draw every shape as a
// rectangle of its variant, and gridless ones a trapezoid as a rectangle.
const TOKEN_SHAPE_SETTINGS = {
	square: {initial: 'RECTANGLE_1', choices: ['RECTANGLE_1', 'RECTANGLE_2']},
	hex: {initial: 'ELLIPSE_1', choices: ['ELLIPSE_1', 'ELLIPSE_2', 'TRAPEZOID_1', 'TRAPEZOID_2', 'RECTANGLE_1', 'RECTANGLE_2']},
	gridless: {initial: 'RECTANGLE_1', choices: ['ELLIPSE_1', 'ELLIPSE_2', 'RECTANGLE_1', 'RECTANGLE_2']}
};

function registerTokenShapeSettings() {
	for (const [gridName, {initial, choices}] of Object.entries(TOKEN_SHAPE_SETTINGS)) {
		settings.register(
			`general.${gridName}.token-shape`,
			new foundry.data.fields.NumberField({
				required: true,
				persisted: true,
				nullable: false,
				initial: CONST.TOKEN_SHAPES[initial],
				integer: true,
				choices: shapeChoices(choices)
			}),
			{hint: ''}
		);
	}
}

const gridNameOf = grid => (grid.isSquare ? 'square' : grid.isHexagonal ? 'hex' : 'gridless');

// A token without a shape (a prototype token's is unset by default) gets the setting's for its scene's grid instead of
// core's. A shape of its own is kept.
function fillTokenShape(wrapped, token, data, ...args) {
	const grid = token.parent?.grid;
	if (data && data.shape == null && grid) {
		data.shape = settings.get(`general.${gridNameOf(grid)}.token-shape`);
	}
	return wrapped(data, ...args);
}

function addAlternateShapeButton(hud, element) {
	const alternateShape = tokenDocuments.tokenShapeAlternate(hud.document);
	if (!hud.document.isOwner) {
		return;
	}
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'control-icon';
	button.dataset.tooltip = '';
	button.ariaLabel = game.i18n.format('f2e-grid-enhancements.general.token.alternate', {
		shape: game.i18n.localize(`TOKEN.SHAPES.${SHAPE_NAMES_BY_VALUE[alternateShape]}.label`)
	});
	button.innerHTML = '<i class="fa-solid fa-shapes" inert></i>';
	button.addEventListener('click', () => {
		const tokens = new Set([hud.document, ...(canvas.tokens?.controlled.map(controlled => controlled.document) ?? [])]);
		const updates = [];
		for (const tokenDocument of tokens) {
			const shape = tokenDocuments.tokenShapeAlternate(tokenDocument);
			if (tokenDocument.isOwner) {
				updates.push({_id: tokenDocument.id, shape, ...positionSnappedForShape(tokenDocument, shape)});
			}
		}
		if (updates.length) {
			hud.document.parent.updateEmbeddedDocuments('Token', updates);
		}
	});
	element.querySelector('.col.left')?.append(button);
}

// Only for a token already snapped to the grid; otherwise its position is left as it is.
function positionSnappedForShape(tokenDocument, shape) {
	if (tokenDocument.width < 1 || tokenDocument.height < 1 || tokenDocument.parent.grid.isGridless) {
		return {};
	}
	const snapped = tokenDocument.getSnappedPosition();
	if (Math.abs(snapped.x - tokenDocument.x) >= 0.5 || Math.abs(snapped.y - tokenDocument.y) >= 0.5) {
		return {};
	}
	const {x, y} = tokenDocument._gridOffsetToPosition(tokenDocument._positionToGridOffset(), {shape});
	return {x, y};
}
