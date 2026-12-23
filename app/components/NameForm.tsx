import { useEffect, useState, type FormEvent } from 'react'
import { useActionData, useFetcher } from 'react-router'
import { z } from 'zod'
import { StatusButton } from '~/components/StatusButton'
import { Card, CardContent, CardHeader, CardTitle } from '~/components/ui/card'
import { Input } from '~/components/ui/input'
import { jsonToFormData } from '~/utils/deserialise'
import { emailName, PersonNameSchema, type Person } from '~/utils/person-name'

// showToastOnError erases the action's return type
const NameAnswer = z.union([z.object({ savedName: z.string().nullable() }), z.object({ nameError: z.string() })])
export type NameAnswer = z.infer<typeof NameAnswer>

/** What the board calls you; no password needed, since it changes nothing about who can sign in. */
export function NameForm({ email, name }: Person) {
	const fetcher = useFetcher<unknown>()
	const [value, setValue] = useState(name ?? '')
	const [typedError, setTypedError] = useState<string | null>(null)
	const [isEdited, setIsEdited] = useState(false)
	// A submit before React has loaded answers with the page itself
	const posted = useActionData<unknown>()
	const answer = NameAnswer.safeParse(fetcher.data ?? posted).data
	const isAnswered = answer !== undefined && !isEdited && fetcher.state === 'idle'
	const error = typedError ?? (isAnswered && 'nameError' in answer ? answer.nameError : null)
	const isSaved = isAnswered && error === null && 'savedName' in answer

	// The name as it was saved, without stray spaces
	const { data } = fetcher
	useEffect(() => {
		const saved = NameAnswer.safeParse(data).data
		if (saved && 'savedName' in saved) setValue(saved.savedName ?? '')
	}, [data])

	const submit = (event: FormEvent) => {
		event.preventDefault()
		const parsed = PersonNameSchema.safeParse(value)
		setTypedError(parsed.success ? null : parsed.error.issues[0].message)
		if (!parsed.success) return
		setIsEdited(false)
		void fetcher.submit(jsonToFormData({ type: 'setName', name: parsed.data }), { method: 'post' })
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>
					<label htmlFor='name'>Your name</label>
				</CardTitle>
			</CardHeader>
			<CardContent>
				<form method='post' onSubmit={submit}>
					<input type='hidden' name='type' value='setName' />
					<div className='flex flex-col gap-2 sm:flex-row'>
						<Input
							id='name'
							name='name'
							value={value}
							onChange={event => {
								setValue(event.target.value)
								setTypedError(null)
								setIsEdited(true)
							}}
							placeholder={emailName(email)}
							autoComplete='name'
							aria-invalid={error !== null}
							aria-describedby='name-note'
						/>
						<StatusButton type='submit' status={fetcher.state} className='shrink-0'>
							Save name
						</StatusButton>
					</div>
					<p id='name-note' aria-live='polite' className='mt-2 text-sm text-muted-foreground wrap-anywhere'>
						{error !== null ? (
							<span className='text-red-300'>{error}</span>
						) : isSaved ? (
							<span className='text-emerald-300'>Saved</span>
						) : (
							`People on your boards see this instead of ${emailName(email)}.`
						)}
					</p>
				</form>
			</CardContent>
		</Card>
	)
}
