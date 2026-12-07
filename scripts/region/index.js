import * as coreHandoff from './barrier/core-handoff.js';
import * as roofPlan from './barrier/roof-plan.js';
import * as sheet from './barrier/sheet.js';
import * as barrierType from './barrier/type.js';
import * as cones from './cone.js';
import * as convert from './convert.js';
import * as flatten from './flatten.js';
import * as gridPointTool from './grid-point-tool.js';
import * as levelImages from './level.js';
import * as surfaceFeatures from './surface-features.js';
import * as tile from './tile.js';

export function install() {
	coreHandoff.install();
	cones.install();
	roofPlan.install();
	barrierType.install();
	surfaceFeatures.install();
	convert.install();
	sheet.install();
	gridPointTool.install();
	flatten.install();
	tile.install();
	levelImages.install();
}
