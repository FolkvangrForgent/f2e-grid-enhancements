import * as constants from '../constants.js';

// The module's title from its manifest, there from the start (translations are only loaded after init, too late for the
// patches logged at import). The crate can log before Foundry has made `game`.
const withModulePrefix = message => `${globalThis.game?.modules?.get(constants.MODULE_ID)?.title ?? constants.MODULE_ID} | ${message}`;

export const info = (message, ...details) => console.info(withModulePrefix(message), ...details);
export const warn = (message, ...details) => console.warn(withModulePrefix(message), ...details);
export const error = (message, ...details) => console.error(withModulePrefix(message), ...details);
