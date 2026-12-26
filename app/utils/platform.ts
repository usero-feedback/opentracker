/** Apple keyboards have a Command key where others use Ctrl. Only for the browser: the server can't tell. */
export const isApple = (): boolean => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent)

/** How the key is written. */
export const commandKey = (): string => (isApple() ? '⌘' : 'Ctrl')
