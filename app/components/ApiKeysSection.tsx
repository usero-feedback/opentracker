import { formatDistanceToNow } from 'date-fns'
import { Check, Copy, Pencil } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useFetcher } from 'react-router'
import { StatusButton } from '~/components/StatusButton'
import { Button } from '~/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '~/components/ui/card'
import { Input } from '~/components/ui/input'
import { jsonToFormData } from '~/utils/deserialise'

export type ApiKeySummary = {
	id: string
	name: string
	prefix: string
	lastUsedAt: string | null
	createdAt: string
}

type CreatedKey = { key: string; name: string }

// showToastOnError erases the action's return type, so narrow the fetcher payload by hand.
function readCreatedKey(data: unknown): CreatedKey | null {
	if (typeof data !== 'object' || data === null) return null
	const { newApiKey, newApiKeyName } = data as { newApiKey?: unknown; newApiKeyName?: unknown }
	if (typeof newApiKey !== 'string') return null
	return { key: newApiKey, name: typeof newApiKeyName === 'string' ? newApiKeyName : 'API key' }
}

export const KEY_NAME_MAX = 60

// Presence and the key list show names, so two keys must never share one
export function sameKeyName(a: string, b: string): boolean {
	return a.trim().toLowerCase() === b.trim().toLowerCase()
}

export function duplicateKeyNameMessage(name: string): string {
	return `You already have a key called ${name.trim()}.`
}

function readKeyNameError(data: unknown): string | null {
	if (typeof data !== 'object' || data === null || !('keyNameError' in data)) return null
	return typeof data.keyNameError === 'string' ? data.keyNameError : null
}

function wasRenamed(data: unknown): boolean {
	return typeof data === 'object' && data !== null && 'keyRenamed' in data && data.keyRenamed === true
}

function ago(iso: string) {
	return formatDistanceToNow(new Date(iso), { addSuffix: true })
}

export function nextKeyName(taken: string[]): string {
	const base = 'Claude Code'
	let name = base
	for (let n = 2; taken.some(t => sameKeyName(t, name)); n++) name = `${base} ${n}`
	return name
}

function mcpAddCommand(mcpUrl: string, key: string): string {
	return `claude mcp add --transport http tracker ${mcpUrl} --header "Authorization: Bearer ${key}"`
}

// Safari only allows a copy that starts in the click, so the text is handed over as a promise
async function copyWhenReady(text: Promise<string>): Promise<void> {
	const blob = text.then(t => new Blob([t], { type: 'text/plain' }))
	blob.catch(() => {})
	await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
}

export function ApiKeysSection({ apiKeys, mcpUrl }: { apiKeys: ApiKeySummary[]; mcpUrl: string }) {
	const createFetcher = useFetcher()
	const revokeFetcher = useFetcher()
	// Seeded from fetcher.data, then owned here so revalidation and later submits cannot clear it.
	const [created, setCreated] = useState<CreatedKey | null>(null)
	const [confirmingId, setConfirmingId] = useState<string | null>(null)
	const [copied, setCopied] = useState(false)
	const pendingCopy = useRef<{ resolve: (command: string) => void; reject: () => void } | null>(null)

	useEffect(() => {
		const next = readCreatedKey(createFetcher.data)
		if (next) {
			setCreated(next)
			pendingCopy.current?.resolve(mcpAddCommand(mcpUrl, next.key))
		} else {
			pendingCopy.current?.reject()
		}
		pendingCopy.current = null
	}, [createFetcher.data, mcpUrl])

	useEffect(() => {
		if (!copied) return
		const t = setTimeout(() => setCopied(false), 2000)
		return () => clearTimeout(t)
	}, [copied])

	const creating = createFetcher.state !== 'idle'
	const revoking = revokeFetcher.state !== 'idle'
	const nameError = creating ? null : readKeyNameError(createFetcher.data)
	// Follows a rename made while the command is still on screen
	const createdName = apiKeys.find(k => created?.key.startsWith(k.prefix))?.name ?? created?.name ?? ''

	const handleCreate = (e: React.FormEvent<HTMLFormElement>) => {
		e.preventDefault()
		if (creating) return
		const command = new Promise<string>((resolve, reject) => {
			pendingCopy.current = { resolve, reject }
		})
		// If the browser refuses, the Copy button beside the command is still there
		copyWhenReady(command).then(
			() => setCopied(true),
			() => {},
		)
		const name = nextKeyName(apiKeys.map(k => k.name))
		createFetcher.submit(jsonToFormData({ type: 'createApiKey', name }), { method: 'post' })
	}

	const handleRevoke = (id: string) => {
		revokeFetcher.submit(jsonToFormData({ type: 'revokeApiKey', id }), { method: 'post' })
		setConfirmingId(null)
		// A revoked key must not stay in the command
		const revoked = apiKeys.find(k => k.id === id)
		if (created && revoked && created.key.startsWith(revoked.prefix)) setCreated(null)
	}

	return (
		<Card id='api-keys' className='scroll-mt-6'>
			<CardHeader>
				<CardTitle>Connect an agent</CardTitle>
				<CardDescription>One key works for every project you're on.</CardDescription>
			</CardHeader>
			<CardContent className='space-y-5'>
				{apiKeys.length > 0 && (
					<ul className='divide-y rounded-lg border'>
						{apiKeys.map(key => (
							<li key={key.id} className='px-4 py-3 text-sm'>
								{confirmingId === key.id ? (
									<RevokeConfirm name={key.name} onConfirm={() => handleRevoke(key.id)} onCancel={() => setConfirmingId(null)} />
								) : (
									<KeyRow apiKey={key} revoking={revoking} onRevoke={() => setConfirmingId(key.id)} />
								)}
							</li>
						))}
					</ul>
				)}

				<div role='status'>
					{created ? (
						<ConnectCommand
							created={{ key: created.key, name: createdName }}
							mcpUrl={mcpUrl}
							copied={copied}
							onCopied={() => setCopied(true)}
							onDismiss={() => setCreated(null)}
						/>
					) : (
						<form onSubmit={handleCreate}>
							<StatusButton type='submit' status={createFetcher.state} disabled={creating} className='w-full sm:w-auto'>
								Create a key and copy the command
							</StatusButton>
							{nameError && (
								<p role='alert' className='mt-1.5 text-sm text-destructive'>
									{nameError}
								</p>
							)}
						</form>
					)}
				</div>
			</CardContent>
		</Card>
	)
}

interface KeyRowProps {
	apiKey: ApiKeySummary
	revoking: boolean
	onRevoke: () => void
}

function KeyRow({ apiKey, revoking, onRevoke }: KeyRowProps) {
	const [editing, setEditing] = useState(false)
	// Puts focus back on the pencil once a rename ends
	const [edited, setEdited] = useState(false)
	const stopEditing = () => {
		setEditing(false)
		setEdited(true)
	}
	if (editing) return <RenameKey apiKey={apiKey} onDone={stopEditing} />

	return (
		<div className='flex items-center justify-between gap-4'>
			<div className='min-w-0'>
				{/* The prefix drops below on a phone, so the name has the room */}
				<div className='flex flex-col sm:flex-row sm:items-center sm:gap-1'>
					<div className='flex min-w-0 items-center gap-1'>
						<span className='truncate font-medium'>{apiKey.name}</span>
						<Button
							type='button'
							variant='ghost'
							size='icon'
							autoFocus={edited}
							aria-label={`Rename ${apiKey.name}`}
							title='Rename'
							onClick={() => setEditing(true)}
							className='-my-2 h-8 w-8 shrink-0 text-muted-foreground [&_svg]:size-3.5'
						>
							<Pencil aria-hidden />
						</Button>
					</div>
					<span className='shrink-0 font-mono text-xs text-muted-foreground'>{apiKey.prefix}&hellip;</span>
				</div>
				<div className='mt-0.5 text-xs text-muted-foreground'>
					Created {ago(apiKey.createdAt)}. {apiKey.lastUsedAt ? `Last used ${ago(apiKey.lastUsedAt)}.` : 'Never used.'}
				</div>
			</div>
			<Button
				type='button'
				variant='ghost'
				size='sm'
				disabled={revoking}
				onClick={onRevoke}
				className='shrink-0 text-muted-foreground hover:text-destructive'
			>
				Revoke
			</Button>
		</div>
	)
}

function RenameKey({ apiKey, onDone }: { apiKey: ApiKeySummary; onDone: () => void }) {
	const fetcher = useFetcher()
	const [name, setName] = useState(apiKey.name)
	const saving = fetcher.state !== 'idle'
	const error = saving ? null : readKeyNameError(fetcher.data)
	const errorId = `rename-error-${apiKey.id}`

	// Idle again means the list has reloaded, so the old name never flashes back
	useEffect(() => {
		if (fetcher.state === 'idle' && wasRenamed(fetcher.data)) onDone()
	}, [fetcher.state, fetcher.data, onDone])

	const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
		e.preventDefault()
		const next = name.trim()
		if (saving || next === '') return
		if (next === apiKey.name) return onDone()
		fetcher.submit(jsonToFormData({ type: 'renameApiKey', id: apiKey.id, name: next }), { method: 'post' })
	}

	return (
		<form onSubmit={handleSubmit} className='flex flex-wrap items-start justify-end gap-2'>
			<div className='min-w-0 flex-1 basis-40'>
				<Input
					aria-label={`New name for ${apiKey.name}`}
					aria-invalid={error !== null}
					aria-describedby={error ? errorId : undefined}
					autoFocus
					autoComplete='off'
					maxLength={KEY_NAME_MAX}
					value={name}
					onFocus={e => e.currentTarget.select()}
					onChange={e => setName(e.target.value)}
					onKeyDown={e => e.key === 'Escape' && onDone()}
					className='h-8'
				/>
				{error && (
					<p id={errorId} role='alert' className='mt-1.5 text-sm text-destructive'>
						{error}
					</p>
				)}
			</div>
			<div className='flex shrink-0 gap-2'>
				<Button type='button' variant='ghost' size='sm' onClick={onDone}>
					Cancel
				</Button>
				<Button type='submit' size='sm' disabled={saving || name.trim() === ''}>
					Save
				</Button>
			</div>
		</form>
	)
}

interface ConnectCommandProps {
	/** The key just made, shown this once */
	created: CreatedKey
	mcpUrl: string
	copied: boolean
	onCopied: () => void
	onDismiss: () => void
}

function ConnectCommand({ created, mcpUrl, copied, onCopied, onDismiss }: ConnectCommandProps) {
	const commandRef = useRef<HTMLElement>(null)
	const command = mcpAddCommand(mcpUrl, created.key)

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(command)
			onCopied()
		} catch {
			// Clipboard blocked (permissions, insecure context): select the text so Cmd+C still works.
			const el = commandRef.current
			if (el) window.getSelection()?.selectAllChildren(el)
		}
	}

	return (
		<div className='rounded-lg border border-amber-400/40 bg-amber-400/10 p-4'>
			<div className='flex items-start justify-between gap-4'>
				<div>
					<p className='font-medium text-amber-100'>Key created for {created.name}</p>
					<p className='mt-0.5 text-xs text-amber-200/80'>Run this in your project. The key is shown once.</p>
				</div>
				<Button
					type='button'
					variant='ghost'
					size='sm'
					onClick={onDismiss}
					className='shrink-0 text-amber-200 hover:bg-amber-400/15 hover:text-amber-100'
				>
					Done
				</Button>
			</div>
			<div className='mt-3 flex flex-col gap-2 sm:flex-row sm:items-start'>
				<code
					ref={commandRef}
					aria-label='Command to connect Claude Code'
					className='min-w-0 flex-1 select-all rounded-md border bg-background px-3 py-2 font-mono text-xs leading-relaxed break-all text-foreground'
				>
					{command}
				</code>
				<Button type='button' variant='outline' autoFocus onClick={copy} className='w-24 shrink-0 self-end sm:self-start'>
					{copied ? (
						<>
							<Check className='h-4 w-4' aria-hidden /> Copied
						</>
					) : (
						<>
							<Copy className='h-4 w-4' aria-hidden /> Copy
						</>
					)}
				</Button>
			</div>
		</div>
	)
}

function RevokeConfirm({ name, onConfirm, onCancel }: { name: string; onConfirm: () => void; onCancel: () => void }) {
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel()
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [onCancel])

	return (
		<div className='flex flex-wrap items-center justify-between gap-3'>
			<div className='min-w-0'>
				<span className='font-medium'>Revoke {name}?</span>
				<div className='mt-0.5 text-xs text-muted-foreground'>Anything using it stops working straight away.</div>
			</div>
			<div className='flex shrink-0 gap-2'>
				<Button type='button' variant='ghost' size='sm' onClick={onCancel}>
					Cancel
				</Button>
				<Button type='button' variant='destructive' size='sm' autoFocus onClick={onConfirm}>
					Revoke key
				</Button>
			</div>
		</div>
	)
}
