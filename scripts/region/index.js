import * as roofPlan from './barrier/roof-plan.js';
import * as sheet from './barrier/sheet.js';
import * as barrierType from './barrier/type.js';

export function install() {
	roofPlan.install();
	barrierType.install();
	sheet.install();
}
