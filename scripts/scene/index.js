import * as absoluteElevation from './absolute-elevation.js';
import * as autoChangeLevel from './auto-change-level.js';
import * as defaults from './defaults.js';

export function install() {
	defaults.install();
	absoluteElevation.install();
	autoChangeLevel.install();
}
