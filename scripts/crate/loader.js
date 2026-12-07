import * as logs from '../foundry/log.js';

// The crate starts loading when this file is imported, and the canvas waits for it to load or fail before it is made
// (perception/index.js). Failing, the module stays off for the session: main.js turns its patches off and says so, and
// isWasmReady stays false.

// node_scripts/build.mjs fills in the module's version, so a host that caches module files never pairs these scripts with a
// crate from another build.
const MODULE_VERSION = '#{VERSION}#';
const WASM_URL = new URL(`../../wasm/f2e_grid.wasm?v=${encodeURIComponent(MODULE_VERSION)}`, import.meta.url);
const REBUILD_HINT = 'rebuild the module with npm run build';

// status: 'loading', 'ready', or 'failed: ...'. module is kept for the floor lighting's workers.
export const wasm = {module: null, exports: null, status: 'loading'};

export const wasmReady = (async () => {
	try {
		const response = await fetch(WASM_URL);
		if (!response.ok) {
			throw new Error(`${response.status} ${response.statusText}`);
		}
		wasm.module = await WebAssembly.compile(await response.arrayBuffer());
		const {exports} = await WebAssembly.instantiate(wasm.module, {});
		wasm.exports = exports;
		wasm.status = 'ready';
		return true;
	} catch (error) {
		wasm.status = `failed: ${error.message}`;
		logs.error('the WebAssembly module could not load; the module is off', error);
		return false;
	}
})();

export const isWasmReady = () => wasm.exports !== null;

// A trap leaves the module's state unknown: it is reported once, asking for a reload, and every call after it can fail too.
export function callWasm(run) {
	if (!wasm.exports) {
		throw new Error(`the WebAssembly module is not loaded (${wasm.status})`);
	}
	try {
		return run(wasm.exports);
	} catch (error) {
		if (!wasm.status.startsWith('failed')) {
			wasm.status = `failed: ${error.message}`;
			logs.error('the WebAssembly module failed; reload to recover', error);
			globalThis.ui?.notifications?.error('f2e-grid-enhancements.general.crate.crashed', {localize: true, permanent: true});
		}
		throw error;
	}
}

// Inside callWasm: an upload the crate did not read exactly as written means its layout and these scripts' disagree, and the
// error turns the module off.
export function assertUploadRead(isExactlyRead, upload) {
	if (!isExactlyRead) {
		throw new Error(`the crate did not read the ${upload} upload as it was written: ${REBUILD_HINT}`);
	}
}
