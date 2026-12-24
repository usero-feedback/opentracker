/** Whether shortcuts go with Cmd rather than Ctrl. Only for what is drawn in the browser. */
export const isApple = (): boolean => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent)
