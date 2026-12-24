import { data, type LoaderFunctionArgs } from 'react-router'
import { z } from 'zod'
import { requireApiUser } from '~/utils/api-auth.server'
import { queryOf } from '~/utils/api-read.server'
import { getPrisma } from '~/utils/db.server'
import { isWaiting } from '~/utils/waiting'

const MAX_IDS = 50

const Query = z.strictObject({
	ids: z
		.string()
		.transform(ids => [...new Set(ids.split(',').map(id => id.trim()))].filter(id => id !== ''))
		.pipe(z.array(z.string()).min(1, 'Give at least one story id').max(MAX_IDS, `At most ${MAX_IDS} story ids`)),
})

/** Where stories stand now, by the ids they keep when they change projects. One the key's user can't read is left out, not named. */
export async function loader({ request, context }: LoaderFunctionArgs) {
	try {
		const user = await requireApiUser(request, context)
		const { ids } = Query.parse(queryOf(request))
		const found = await getPrisma({ context }).story.findMany({
			where: { id: { in: ids }, project: { members: { some: { userId: user.id } } } },
			select: { id: true, projectId: true, number: true, title: true, state: true, acceptedAt: true, finishedAt: true },
		})
		const { origin } = new URL(request.url)
		const stories = found.map(({ acceptedAt, finishedAt, ...story }) => ({
			...story,
			acceptedAt: story.state === 'accepted' ? (acceptedAt?.toISOString() ?? null) : null,
			finishedAt: isWaiting(story.state) ? (finishedAt?.toISOString() ?? null) : null,
			url: `${origin}/tracker/${story.projectId}?story=${story.number}`,
		}))
		return data({ stories })
	} catch (error) {
		// 401 and 429 from the auth helper are already the intended response
		if (error instanceof Response) throw error
		if (error instanceof z.ZodError) return data({ error: 'Validation error', details: error.issues }, { status: 400 })
		console.error('REST read of stories failed:', error)
		return data({ error: 'Internal server error' }, { status: 500 })
	}
}
