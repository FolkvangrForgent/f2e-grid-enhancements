// The module's title from its manifest, there from the start (translations are only loaded after init, too late for the
// patches logged at import).
const moduleTitle = () => game.modules?.get('f2e-grid-enhancements')?.title ?? 'f2e-grid-enhancements';
const withModulePrefix = message => `${moduleTitle()} | ${message}`;

export const info = (message, ...details) => console.info(withModulePrefix(message), ...details);
export const warn = (message, ...details) => console.warn(withModulePrefix(message), ...details);
export const error = (message, ...details) => console.error(withModulePrefix(message), ...details);
