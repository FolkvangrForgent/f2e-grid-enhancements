// The shapes a region window would make (Reshape Shapes, Create Shapes from Controlled Tiles, Create Shape from Levels), drawn
// over the canvas while it is open and again as its fields change: a faint fill with an outline in the user's colour, holes
// outlined only. Only for a region of the scene being viewed.

// Polygons of [x, y, ...] for a region shape's data, as core outlines it.
function polygonsOf(shape) {
	if (shape.type === 'polygon') {
		return [shape.points];
	}
	const ShapeData = foundry.data.BaseShapeData.TYPES[shape.type];
	return ShapeData ? new ShapeData(shape).polygons.map(polygon => polygon.points) : [];
}

export class ShapesPreview {
	graphics = new PIXI.Graphics();
	// so a slower earlier result never draws over a later one
	drawCount = 0;

	// compute: the window's fields to the shapes, or a promise of them; wait: milliseconds of quiet before drawing again.
	constructor(scene, compute, {wait = 150} = {}) {
		this.compute = compute;
		if (scene === canvas.scene) {
			canvas.interface.addChild(this.graphics);
		}
		this.update = foundry.utils.debounce(form => this.draw(form), wait);
	}

	// Draws now, and again after every change to the window's fields.
	watch(element) {
		const form = element.querySelector('form') ?? element;
		form.addEventListener('input', () => this.update(form));
		form.addEventListener('change', () => this.update(form));
		this.draw(form);
	}

	async draw(form) {
		if (!this.graphics.parent) {
			return;
		}
		const count = ++this.drawCount;
		let shapes;
		try {
			shapes = (await this.compute(new foundry.applications.ux.FormDataExtended(form).object)) ?? [];
		} catch (error) {
			console.error(error);
			shapes = [];
		}
		if (count !== this.drawCount || this.graphics.destroyed) {
			return;
		}
		const graphics = this.graphics.clear();
		const width = 2 / canvas.stage.scale.x;
		const color = game.user.color ?? 0xff8800;
		for (const shape of shapes) {
			for (const points of polygonsOf(shape)) {
				graphics.lineStyle({width, color, alpha: 1});
				graphics.beginFill(color, shape.hole ? 0 : 0.15);
				graphics.drawPolygon(points);
				graphics.endFill();
			}
		}
	}

	destroy() {
		this.graphics.destroy();
	}
}
