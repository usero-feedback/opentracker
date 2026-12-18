import type { LoaderFunctionArgs } from 'react-router'
import { fullStory } from '~/mcp/tools/getStory'
import { apiProjectRead } from '~/utils/api-read.server'

export const loader = (args: LoaderFunctionArgs) =>
	apiProjectRead(args, 404, async (ctx, { project }) => {
		const story = await fullStory(ctx, project, args.params.storyId ?? '')
		return story ? { ok: story } : { error: 'Story not found' }
	})
