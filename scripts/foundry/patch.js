import * as logs from './log.js';

let libWrapperReady = false;
const callbacksWaitingForLibWrapper = [];

export function install() {
	Hooks.once('libWrapper.Ready', () => {
		libWrapperReady = true;
		for (const callback of callbacksWaitingForLibWrapper) {
			callback();
		}
		callbacksWaitingForLibWrapper.length = 0;
	});
}

export function defer(callback) {
	if (libWrapperReady) {
		callback();
	} else {
		callbacksWaitingForLibWrapper.push(callback);
	}
}

export function add(target, wrapper) {
	defer(() => register(target, wrapper));
}

function register(target, wrapper) {
	try {
		libWrapper.register(
			'f2e-grid-enhancements',
			target,
			function (wrapped, ...args) {
				let isWrappedCalled = false;
				let wrappedResult;
				const callWrapped = (...wrappedArgs) => {
					isWrappedCalled = true;
					wrappedResult = wrapped(...wrappedArgs);
					return wrappedResult;
				};
				try {
					return wrapper(callWrapped, this, ...args);
				} catch (error) {
					logs.warn(`${target} errored`, error);
					return isWrappedCalled ? wrappedResult : wrapped(...args);
				}
			},
			'MIXED'
		);
		logs.info(`${target} patched`);
	} catch (error) {
		logs.error(`${target} libWrapper.register failed`, error);
	}
}

// While condition() is false the wrapper is skipped and core's method runs as it is.
export function addWhile(condition, target, wrapper) {
	add(target, (wrapped, self, ...args) => (condition() ? wrapper(wrapped, self, ...args) : wrapped(...args)));
}

export function method(object, name, methodName, wrapper) {
	if (typeof object?.[methodName] !== 'function') {
		logs.error(`${name}#${methodName} is not a method`);
		return;
	}
	defer(() => {
		const targets = (CONFIG.f2eGridEnhancements ??= {});
		targets[name] = object;
		try {
			register(`CONFIG.f2eGridEnhancements.${name}.${methodName}`, wrapper);
		} finally {
			delete targets[name];
			if (!Object.keys(targets).length) {
				delete CONFIG.f2eGridEnhancements;
			}
		}
	});
}
