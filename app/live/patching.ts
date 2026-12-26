/**
 * Boards fetch only the stories others changed, instead of everything. `false` turns all of it off, the drift report included:
 * docs/PERFORMANCE.md, "Live updates".
 */
const PATCH_BOARDS: boolean = false

/** What a browser test sets on the window to turn it on. */
export const PATCH_FLAG = '__patchBoards'

// Also on for a whole dev server with VITE_PATCH_BOARDS=1. A production build drops everything from DEV on, so no visitor can turn it on
export const isPatching = (): boolean =>
	PATCH_BOARDS || (import.meta.env.DEV && (PATCH_FLAG in globalThis || import.meta.env.VITE_PATCH_BOARDS === '1'))

/**
 * Whether the server answers a patched board's requests. Tabs opened while the constant was on go on asking after it is off, and
 * load in full once refused. The server can't see a test's window, so in development it always answers.
 */
export const servesPatches = (): boolean => PATCH_BOARDS || import.meta.env.DEV
