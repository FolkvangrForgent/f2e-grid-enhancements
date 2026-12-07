// Caches that keep their most recently used values: once full, the one unused longest is dropped for each new one. Values
// are shared with every caller: don't change them. An undefined value counts as missing, so it is computed again.
export function leastRecentlyUsed(maxSize) {
	const valuesByKey = new Map();
	function get(key) {
		const value = valuesByKey.get(key);
		if (value !== undefined) {
			// moved to the end, the most recently used
			valuesByKey.delete(key);
			valuesByKey.set(key, value);
		}
		return value;
	}
	function set(key, value) {
		valuesByKey.delete(key);
		if (valuesByKey.size >= maxSize) {
			valuesByKey.delete(valuesByKey.keys().next().value);
		}
		valuesByKey.set(key, value);
	}
	function getOrCompute(key, computeValue) {
		let value = get(key);
		if (value === undefined) {
			value = computeValue();
			set(key, value);
		}
		return value;
	}
	return {get, set, getOrCompute};
}

// One cache for each owner (a grid, a scene, a region's shape), dropped along with it: cacheOf(owner) gives the owner's.
export function create(maxSizePerOwner) {
	const cachesByOwner = new WeakMap();
	return owner => {
		let cache = cachesByOwner.get(owner);
		if (!cache) {
			cachesByOwner.set(owner, (cache = leastRecentlyUsed(maxSizePerOwner)));
		}
		return cache;
	};
}
