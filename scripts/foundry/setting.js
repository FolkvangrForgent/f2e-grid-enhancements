const cachedValuesByKey = new Map();

export function get(key) {
	if (!cachedValuesByKey.has(key)) cachedValuesByKey.set(key, game.settings.get('f2e-grid-enhancements', key));
	return cachedValuesByKey.get(key);
}

const changeListenersByKey = new Map();

export function listen(key, listener) {
	if (!changeListenersByKey.has(key)) changeListenersByKey.set(key, []);
	changeListenersByKey.get(key).push(listener);
}

export function register(key, type, options = {}) {
	if ('onChange' in options) throw new Error(`setting ${key}: react to changes with setting.listen, not an onChange option`);
	const {placeholder, ...config} = options;
	if (placeholder) Object.defineProperty(type, 'placeholder', {get: placeholder, configurable: true});
	game.settings.register('f2e-grid-enhancements', key, {
		name: `f2e-grid-enhancements.setting.${key}.name`,
		hint: `f2e-grid-enhancements.setting.${key}.hint`,
		scope: 'world',
		config: true,
		type,
		...config,
		onChange: (...args) => {
			cachedValuesByKey.delete(key);
			for (const listener of changeListenersByKey.get(key) ?? []) listener(...args);
		}
	});
}
