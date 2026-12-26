/** Whose boards: nobody's, everyone's, or those of the projects with these ids. */
type Patched = 'nobody' | 'everyone' | readonly string[]

/**
 * Boards fetch only the stories others changed, instead of everything. The page, /changed and the drift report all go by this:
 * docs/PERFORMANCE.md, "Live updates". Our own board is cmxrh85e90001sp0d2fguli3g.
 */
const PATCH_BOARDS: Patched = 'nobody'

export const covers = (patched: Patched, projectId: string): boolean =>
	typeof patched === 'string' ? patched === 'everyone' : patched.includes(projectId)

/** What a browser test sets on the window to turn it on. */
export const PATCH_FLAG = '__patchBoards'

// Also on for a whole dev server with VITE_PATCH_BOARDS=1. A production build drops everything from DEV on, so no visitor can turn it on
export const isPatching = (projectId: string): boolean =>
	covers(PATCH_BOARDS, projectId) ||
	(import.meta.env.DEV && (PATCH_FLAG in globalThis || import.meta.env.VITE_PATCH_BOARDS === '1'))

/**
 * Whether the server answers a patched board's requests. Tabs opened while it was on go on asking after it is off, and load in
 * full once refused. The server can't see a test's window, so in development it always answers.
 */
export const servesPatches = (projectId: string): boolean => covers(PATCH_BOARDS, projectId) || import.meta.env.DEV
