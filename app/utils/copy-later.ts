/**
 * Copies text that may still be loading. Safari lets a click write to the clipboard only at once, not after a wait, so it is handed
 * the promise.
 */
export async function copyLater(text: Promise<string>): Promise<void> {
	if (typeof ClipboardItem === 'undefined') return navigator.clipboard.writeText(await text)
	const blob = text.then(loaded => new Blob([loaded], { type: 'text/plain' }))
	// Refused before the text is here, the write never looks at it
	blob.catch(() => {})
	await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
}
