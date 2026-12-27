import { isComposing, keyOf } from '~/hooks/use-keyboard-shortcut'

/** Apple keyboards have a Command key where others use Ctrl. Only for the browser: the server can't tell. */
export const isApple = (): boolean => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent)

/** Command on an Apple keyboard, Ctrl on others, held with this letter alone. */
export const isCommand = (e: KeyboardEvent, letter: string): boolean =>
	keyOf(e) === letter &&
	!e.shiftKey &&
	!e.altKey &&
	!isComposing(e) &&
	(isApple() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)

/** How the key is written. */
export const commandKey = (): string => (isApple() ? '⌘' : 'Ctrl')
