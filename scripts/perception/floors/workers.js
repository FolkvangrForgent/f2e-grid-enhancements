// Each source's lighting, and each mesh of a source's shape (visualizer/mesh.js), is a job that one of a few Web Workers, each with its own copy of the module (floors-worker.js), takes
// as it comes free: lighting then runs off the main thread, sources side by side, and encodedLitFloors shows a source's last
// result until its new one arrives. (Waiting on workers synchronously needs cross-origin isolation, which Foundry's server does
// not set up.)

import * as loaders from '../../crate/loader.js';

// Set while the workers are up.
export const floorsWasm = {
	workers: false
};

let workers = [];
let nextJobId = 0;
const jobsById = new Map();

// Leaves the main thread a core of its own.
const MAX_WORKERS = 4;
const workerCount = () => Math.max(1, Math.min(MAX_WORKERS, (navigator.hardwareConcurrency || 2) - 1));

// Resolves to whether they all came up.
export async function startFloorsWorkers() {
	if (workers.length) {
		return true;
	}
	if (!loaders.wasm.module) {
		return false;
	}
	try {
		const started = Array.from({length: workerCount()}, () => {
			const worker = new Worker(new URL('./floors-worker.js', import.meta.url), {type: 'module'});
			return new Promise((resolve, reject) => {
				worker.onerror = event => reject(new Error(event.message || 'worker failed to start'));
				worker.onmessage = ({data}) => {
					if (data.error) {
						return reject(new Error(data.error));
					}
					workerStates.set(worker, {busy: false});
					worker.onmessage = message => onWorkerMessage(worker, message);
					worker.onerror = error => console.error('f2e-grid-enhancements | a floor lighting worker failed', error);
					resolve(worker);
				};
				worker.postMessage({module: loaders.wasm.module});
			});
		});
		workers = await Promise.all(started);
		return true;
	} catch (error) {
		console.warn('f2e-grid-enhancements | the floor lighting workers could not start; lighting stays on the main thread', error);
		stopFloorsWorkers();
		return false;
	}
}

function stopFloorsWorkers() {
	for (const worker of workers) {
		worker.terminate();
	}
	workers = [];
	for (const job of jobsById.values()) {
		job.reject(new Error('the floor lighting workers stopped'));
	}
	jobsById.clear();
	waitingJobs.length = 0;
}

export const areFloorsWorkersReady = () => loaders.isWasmReady() && floorsWasm.workers && workers.length > 0;

const workerStates = new WeakMap();

// Oldest first.
const waitingJobs = [];

function handOutJobs() {
	for (const worker of workers) {
		const state = workerStates.get(worker);
		if (state.busy) {
			continue;
		}
		const job = waitingJobs.shift();
		if (!job) {
			return;
		}
		state.busy = true;
		// the input goes as a copy the worker takes over (transferred), not structured-cloned
		const input = job.encodedInput.slice();
		worker.postMessage({id: job.id, kind: job.kind, input}, [input.buffer]);
	}
}

function onWorkerMessage(worker, {data: {id, output, error}}) {
	workerStates.get(worker).busy = false;
	const job = jobsById.get(id);
	if (job) {
		jobsById.delete(id);
		if (error) {
			job.reject(new Error(error));
		} else {
			job.resolve(output);
		}
	}
	handOutJobs();
}

export const litFloorsInWorkers = encodedInput => runInWorkers('lit', encodedInput);

export const meshInWorkers = encodedInput => runInWorkers('mesh', encodedInput);

function runInWorkers(kind, encodedInput) {
	if (!workers.length) {
		return Promise.reject(new Error('the floor lighting workers are not running'));
	}
	return new Promise((resolve, reject) => {
		const job = {id: nextJobId++, kind, encodedInput, resolve, reject};
		jobsById.set(job.id, job);
		waitingJobs.push(job);
		handOutJobs();
	});
}
