import * as constants from '../constants.js';
import * as logs from './log.js';

let libWrapperReady = false;
// Off, every wrapper is skipped and core's method runs as it is.
let isOff = false;
export const turnOff = () => {
	isOff = true;
};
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
			constants.MODULE_ID,
			target,
			function (wrapped, ...args) {
				if (isOff) {
					return wrapped(...args);
				}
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
