// The crate starts loading when this file is imported. Foundry does not wait for a module's scripts, so until it is ready (or
// if it cannot load) what needs it falls back to core (isWasmReady).

const WASM_URL = new URL('../../wasm/f2e_grid.wasm', import.meta.url);
// The crate's ABI_VERSION (wasm/src/ffi/mod.rs): the version of every buffer layout these scripts and the crate exchange.
// Bump both together whenever a layout changes.
const CRATE_ABI_VERSION = 10;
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
		const abiVersion = exports.abi_version?.();
		if (abiVersion !== CRATE_ABI_VERSION) {
			throw new Error(`it is from another build (layout version ${abiVersion ?? 'unknown'}, these scripts' ${CRATE_ABI_VERSION}): ${REBUILD_HINT}`);
		}
		wasm.exports = exports;
		wasm.status = 'ready';
		return true;
	} catch (error) {
		wasm.status = `failed: ${error.message}`;
		console.error("f2e-grid-enhancements | the WebAssembly module could not load; movement, perception and the visualizer use core's flat checks", error);
		return false;
	}
})();

export const isWasmReady = () => wasm.exports !== null;

// A trap leaves the module's state unknown, so it is turned off for good and everything falls back to core.
export function callWasm(run) {
	if (!wasm.exports) {
		throw new Error(`the WebAssembly module is not loaded (${wasm.status})`);
	}
	try {
		return run(wasm.exports);
	} catch (error) {
		wasm.exports = null;
		wasm.status = `failed: ${error.message}`;
		console.error("f2e-grid-enhancements | the WebAssembly module failed and is turned off; core's flat checks are used from now on", error);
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
