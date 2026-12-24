/** The browser is asked to save data, so nothing loads before it is needed. */
export function savesData(): boolean {
	const connection: unknown = 'connection' in navigator ? navigator.connection : null
	return typeof connection === 'object' && connection !== null && 'saveData' in connection && connection.saveData === true
}
