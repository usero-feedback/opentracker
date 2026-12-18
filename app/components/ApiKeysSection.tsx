import { formatDistanceToNow } from 'date-fns'
import { Check, Copy, KeyRound } from 'lucide-react'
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

function ago(iso: string) {
	return formatDistanceToNow(new Date(iso), { addSuffix: true })
}

export function mcpAddCommand(mcpUrl: string, key: string): string {
	return `claude mcp add --transport http tracker ${mcpUrl} --header "Authorization: Bearer ${key}"`
}

export function ApiKeysSection({ apiKeys, mcpUrl }: { apiKeys: ApiKeySummary[]; mcpUrl: string }) {
	const createFetcher = useFetcher()
	const revokeFetcher = useFetcher()
	const [name, setName] = useState('')
	// Seeded from fetcher.data, then owned here so revalidation and later submits cannot clear it.
	const [created, setCreated] = useState<CreatedKey | null>(null)
	const [confirmingId, setConfirmingId] = useState<string | null>(null)
	const [nameError, setNameError] = useState<string | null>(null)

	useEffect(() => {
		const next = readCreatedKey(createFetcher.data)
		if (next) {
			setCreated(next)
			setName('')
		}
		setNameError(readKeyNameError(createFetcher.data))
	}, [createFetcher.data])

	const creating = createFetcher.state !== 'idle'
	const revoking = revokeFetcher.state !== 'idle'

	const handleCreate = (e: React.FormEvent<HTMLFormElement>) => {
		e.preventDefault()
		const trimmed = name.trim()
		if (!trimmed || creating) return
		if (apiKeys.some(k => sameKeyName(k.name, trimmed))) {
			setNameError(duplicateKeyNameMessage(trimmed))
			return
		}
		createFetcher.submit(jsonToFormData({ type: 'createApiKey', name: trimmed }), { method: 'post' })
	}

	const handleRevoke = (id: string) => {
		revokeFetcher.submit(jsonToFormData({ type: 'revokeApiKey', id }), { method: 'post' })
		setConfirmingId(null)
	}

	return (
		<Card id='api-keys' className='scroll-mt-6'>
			<CardHeader>
				<CardTitle>Connect an agent</CardTitle>
				<CardDescription>
					Create a key for Claude Code or any MCP client. It acts as you on every project you're a member of.
				</CardDescription>
			</CardHeader>
			<CardContent className='space-y-5'>
				{created && <NewKeyPanel created={created} mcpUrl={mcpUrl} onDismiss={() => setCreated(null)} />}

				{apiKeys.length === 0 ? (
					<div className='flex items-center gap-3 rounded-lg border border-dashed px-4 py-5 text-sm text-muted-foreground'>
						<KeyRound className='h-4 w-4 shrink-0' aria-hidden />
						<span>No keys yet. Name one below to get started.</span>
					</div>
				) : (
					<ul className='divide-y rounded-lg border'>
						{apiKeys.map(key => (
							<li key={key.id} className='px-4 py-3 text-sm'>
								{confirmingId === key.id ? (
									<RevokeConfirm name={key.name} onConfirm={() => handleRevoke(key.id)} onCancel={() => setConfirmingId(null)} />
								) : (
									<div className='flex items-center justify-between gap-4'>
										<div className='min-w-0'>
											<div className='flex items-baseline gap-2'>
												<span className='truncate font-medium'>{key.name}</span>
												<span className='shrink-0 font-mono text-xs text-muted-foreground'>{key.prefix}&hellip;</span>
											</div>
											<div className='mt-0.5 text-xs text-muted-foreground'>
												Created {ago(key.createdAt)}. {key.lastUsedAt ? `Last used ${ago(key.lastUsedAt)}.` : 'Never used.'}
											</div>
										</div>
										<Button
											type='button'
											variant='ghost'
											size='sm'
											disabled={revoking}
											onClick={() => setConfirmingId(key.id)}
											className='shrink-0 text-muted-foreground hover:text-destructive'
										>
											Revoke
										</Button>
									</div>
								)}
							</li>
						))}
					</ul>
				)}

				<form onSubmit={handleCreate}>
					<div className='flex gap-2'>
						<Input
							aria-label='Key name'
							placeholder='Name, e.g. Claude Code on laptop'
							value={name}
							maxLength={60}
							disabled={creating}
							aria-invalid={nameError !== null}
							aria-describedby={nameError ? 'key-name-error' : undefined}
							onChange={e => {
								setName(e.target.value)
								setNameError(null)
							}}
						/>
						<StatusButton type='submit' status={createFetcher.state} disabled={!name.trim() || creating} className='shrink-0'>
							Create key
						</StatusButton>
					</div>
					{nameError && (
						<p id='key-name-error' role='alert' className='mt-1.5 text-sm text-destructive'>
							{nameError}
						</p>
					)}
				</form>
			</CardContent>
		</Card>
	)
}

function NewKeyPanel({ created, mcpUrl, onDismiss }: { created: CreatedKey; mcpUrl: string; onDismiss: () => void }) {
	const [copied, setCopied] = useState(false)
	const commandRef = useRef<HTMLElement>(null)
	const command = mcpAddCommand(mcpUrl, created.key)

	useEffect(() => {
		if (!copied) return
		const t = setTimeout(() => setCopied(false), 2000)
		return () => clearTimeout(t)
	}, [copied])

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(command)
			setCopied(true)
		} catch {
			// Clipboard blocked (permissions, insecure context): select the text so Cmd+C still works.
			const el = commandRef.current
			if (el) window.getSelection()?.selectAllChildren(el)
		}
	}

	return (
		<div role='status' className='rounded-lg border border-amber-400/40 bg-amber-400/10 p-4'>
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
				<Button type='button' variant='outline' onClick={copy} className='w-24 shrink-0 self-end sm:self-start'>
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
