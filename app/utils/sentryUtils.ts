import { describeError, errorToString } from '~/utils/errorToString'

export type SentryResult =
	| { success: true; status: number; eventId?: string }
	| { success: false; error: string; status?: number }

/** The page a request was for, without what lets someone in: a reset link's token is in the query, an invite's in the path. */
export function pageOf(request: Request): string {
	const { pathname } = new URL(request.url)
	const parts = pathname.split('/')
	// Routes match in any case and with letters escaped, so only a path that can't be an invite's is shown whole
	const isShown = parts.length < 3 || /^(tracker|api|blog|auth|mcp|pivotal)$/.test(parts[1])
	return `${request.method} ${isShown ? pathname : `/${parts[1]}/[hidden]`}`
}

const inFull = (args: unknown[]) => args.map(arg => (arg instanceof Error ? describeError(arg) : arg))

let logged = false

/** Makes console.error write errors in full, whoever calls it. Once per isolate. */
export function logErrorsInFull(): void {
	if (logged) return
	logged = true
	const write = console.error
	console.error = (...args: unknown[]) => write(...inFull(args))
}

/** Writes to the log only, once console.error also goes to Sentry. */
let writeToLog: ((...args: unknown[]) => void) | null = null

/** Sends console.error to Sentry too. Once per isolate: wrapping on every render sent each error once per render so far. */
export function forwardConsoleErrors(dsn: string): void {
	if (writeToLog) return
	const write = console.error
	writeToLog = write
	console.error = (...args: unknown[]) => {
		write(...args)
		void sendToSentry(args, dsn)
	}
}

/** For an error the caller sends to Sentry itself, so it isn't counted twice. */
export function logOnly(...args: unknown[]): void {
	const write = writeToLog ?? console.error
	write(...args)
}

// Function to send errors to Sentry via HTTP API
export async function sendToSentry(args: unknown[], dsn: string, page?: string): Promise<SentryResult> {
	console.log('sending to sentry')
	const message = args.map(errorToString).join(' ')
	// Beside the message, which Sentry groups by
	const details = args.filter(arg => arg instanceof Error).map(error => describeError(error))
	const [, projectId] = dsn.match(/\/(\d+)$/) || []
	const [, key] = dsn.match(/\/\/([^@]+)@/) || []

	if (!projectId || !key) {
		return { success: false, error: 'Invalid DSN: could not extract projectId or key' }
	}

	try {
		const response = await fetch(`https://sentry.io/api/${projectId}/store/`, {
			method: 'POST',
			headers: {
				'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${key}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({
				message,
				level: 'error',
				platform: 'javascript',
				extra: { page, details: details.length > 0 ? details.join('\n') : undefined },
				timestamp: new Date().toISOString(),
			}),
		})

		if (response.ok) {
			let eventId: string | undefined
			try {
				const data = (await response.json()) as { id?: string }
				eventId = data.id
			} catch {
				// ignore parse errors
			}
			return { success: true, status: response.status, eventId }
		} else {
			let text = ''
			try {
				text = await response.text()
			} catch {
				// ignore read errors
			}
			return { success: false, error: text || response.statusText, status: response.status }
		}
	} catch (e) {
		return { success: false, error: errorToString(e) }
	}
}
