import type { LoaderFunctionArgs } from 'react-router'
import { z } from 'zod'
import { storyUrl } from '~/mcp/access'
import { serializeHistory } from '~/mcp/tools/getStory'
import { apiProjectRead, queryOf } from '~/utils/api-read.server'
import { createTrackerDb } from '~/utils/tracker-db.server'

// "<time>_<event id>" of the last change on the page before, so changes made while paging never shift a page
const Cursor = z
	.string()
	.regex(/^[^_]+_[^_]+$/, 'Pass nextCursor from the page before.')
	.transform(cursor => cursor.split('_'))
	.pipe(z.tuple([z.iso.datetime(), z.string()]))
	.transform(([at, id]) => ({ at: new Date(at), id }))

const Query = z.strictObject({
	limit: z.coerce.number().int().min(1).max(200).default(50),
	cursor: Cursor.optional(),
})

export const loader = (args: LoaderFunctionArgs) =>
	apiProjectRead(args, 400, async (ctx, { project }) => {
		const { limit, cursor } = Query.parse(queryOf(args.request))
		const found = await createTrackerDb(ctx.prisma, project.id).getActivity(limit + 1, cursor)
		const events = found.slice(0, limit)
		const changes = serializeHistory(events)
		const last = found.length > limit ? events.at(-1) : undefined
		return {
			ok: {
				activity: events.map(({ id, story }, i) => ({
					id,
					story: { ...story, url: storyUrl(ctx, project.id, story.number) },
					...changes[i],
				})),
				nextCursor: last ? `${last.createdAt.toISOString()}_${last.id}` : null,
			},
		}
	})
