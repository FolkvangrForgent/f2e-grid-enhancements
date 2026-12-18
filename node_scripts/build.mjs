import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {compilePack} from '@foundryvtt/foundryvtt-cli';

const gitOutput = (...args) => {
	try {
		return execFileSync('git', args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
	} catch {
		return '';
	}
};

// each system's name for its compendium of conditions
const CONDITIONS_PACK = {pf2e: 'conditionitems', sf2e: 'conditions'};

const replaceSystemPlaceholders = system => entry => {
	Object.assign(entry, JSON.parse(JSON.stringify(entry).replaceAll('<system>', system).replaceAll('<conditions>', CONDITIONS_PACK[system])));
};

fs.rmSync('build', {recursive: true, force: true});

for (const system of ['pf2e', 'sf2e']) {
	for (const pack of ['off-guard-toggle', 'take-cover']) {
		await compilePack(`packs/system/f2e/${pack}`, `build/packs/system/f2e/${pack}-${system}`, {transformEntry: replaceSystemPlaceholders(system)});
	}
}

try {
	execFileSync('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown', '--manifest-path', 'wasm/Cargo.toml'], {stdio: 'inherit'});
} catch (error) {
	console.error(`Could not build the WebAssembly module (${error.message.split('\n')[0]}).`);
	process.exit(1);
}
fs.mkdirSync('build/wasm', {recursive: true});
fs.copyFileSync('wasm/target/wasm32-unknown-unknown/release/f2e_grid.wasm', 'build/wasm/f2e_grid.wasm');

for (const folder of ['scripts', 'languages']) {
	fs.cpSync(folder, `build/${folder}`, {recursive: true});
}
const releaseTag = process.env.RELEASE_TAG;
const version = (releaseTag || gitOutput('describe', '--tags', '--always', '--dirty') || 'dev').replace(/^v/, '');
const url = gitOutput('remote', 'get-url', 'origin').replace(/\.git$/, '');
const manifestUrl = releaseTag ? `${url}/releases/latest/download/module.json` : '';
const downloadUrl = releaseTag ? `${url}/releases/download/${releaseTag}/module.zip` : '';
// the release's notes are the changelog; the readme as it was at that release
const changelogUrl = releaseTag ? `${url}/releases/tag/${releaseTag}` : `${url}/releases`;
const readmeUrl = `${url}/blob/${releaseTag || 'main'}/README.md`;
const manifest = fs
	.readFileSync('module.json', 'utf8')
	.replaceAll('#{VERSION}#', version)
	.replaceAll('#{URL}#', url)
	.replaceAll('#{MANIFEST}#', manifestUrl)
	.replaceAll('#{DOWNLOAD}#', downloadUrl)
	.replaceAll('#{CHANGELOG}#', changelogUrl)
	.replaceAll('#{README}#', readmeUrl);
fs.writeFileSync('build/module.json', manifest);
// the crate's URL carries the version (scripts/crate/loader.js)
const loaderPath = 'build/scripts/crate/loader.js';
fs.writeFileSync(loaderPath, fs.readFileSync(loaderPath, 'utf8').replaceAll('#{VERSION}#', version));
console.log(`Built f2e-grid-enhancements ${version} in build/`);
