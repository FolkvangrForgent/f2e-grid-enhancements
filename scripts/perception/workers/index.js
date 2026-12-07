// A few Web Workers, each with its own copy of the module (worker.js), take lighting and mesh jobs as they come free.
// Results arrive asynchronously: waiting synchronously needs cross-origin isolation, which Foundry's server does not set up.

import * as loaders from '../../crate/loader.js';
import * as logs from '../../foundry/log.js';

let workers = [];
let nextJobId = 0;
const jobsById = new Map();

// Leaves the main thread a core of its own.
const MAX_WORKERS = 4;

// Resolves to whether they all came up.
export async function startWorkers() {
	if (workers.length) {
		return true;
	}
	if (!loaders.wasm.module) {
		return false;
	}
	try {
		const started = Array.from({length: Math.max(1, Math.min(MAX_WORKERS, (navigator.hardwareConcurrency || 2) - 1))}, () => {
			const worker = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'});
			return new Promise((resolve, reject) => {
				worker.onerror = event => reject(new Error(event.message || 'worker failed to start'));
				worker.onmessage = ({data}) => {
					if (data.error) {
						return reject(new Error(data.error));
					}
					workerStates.set(worker, {busy: false});
					worker.onmessage = message => onWorkerMessage(worker, message);
					worker.onerror = error => logs.error('a worker failed', error);
					resolve(worker);
				};
				worker.postMessage({module: loaders.wasm.module});
			});
		});
		workers = await Promise.all(started);
		return true;
	} catch (error) {
		logs.warn('the workers could not start; lighting and meshing stay on the main thread', error);
		stopWorkers();
		return false;
	}
}

export function stopWorkers() {
	for (const worker of workers) {
		worker.terminate();
	}
	workers = [];
	for (const job of jobsById.values()) {
		job.reject(new Error('the workers stopped'));
	}
	jobsById.clear();
	waitingJobs.length = 0;
}

export const areWorkersReady = () => workers.length > 0;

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
		// transferred to the worker, not structured-cloned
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
		return Promise.reject(new Error('the workers are not running'));
	}
	return new Promise((resolve, reject) => {
		const job = {id: nextJobId++, kind, encodedInput, resolve, reject};
		jobsById.set(job.id, job);
		waitingJobs.push(job);
		handOutJobs();
	});
}

// One job running per key and only the newest waiting: a newer task replaces the waiting one, since only the latest matters.
// run(key, task) handles its own errors; canRunWaiting(key, task) decides whether a waiting task still runs.
export function latestJobQueue({run, canRunWaiting = () => true, jobsByKey = new Map()}) {
	async function start(key, job, task) {
		job.running = true;
		try {
			await run(key, task);
		} finally {
			job.running = false;
			const waitingTask = job.next;
			job.next = null;
			if (waitingTask && canRunWaiting(key, waitingTask)) {
				start(key, job, waitingTask);
			}
		}
	}
	return (key, task) => {
		let job = jobsByKey.get(key);
		if (!job) {
			jobsByKey.set(key, (job = {running: false, next: null}));
		}
		if (job.running) {
			job.next = task;
			return;
		}
		start(key, job, task);
	};
}
