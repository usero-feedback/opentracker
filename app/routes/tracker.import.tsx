import type { ActionFunctionArgs } from 'react-router'
import { z } from 'zod'
import { contextToBackendConfig } from '~/utils/backendConfig'
import { getPrisma } from '~/utils/db.server'
import { deserialise } from '~/utils/deserialise'
import {
	abortImport,
	importBlockers,
	ImportNotFoundError,
	ImportRejectedError,
	importEpics,
	ImportRequestSchema,
	importStories,
	startImport,
} from '~/utils/pivotal-import/import.server'
import { ExportImportRequestSchema, importExportStories, startExportImport } from '~/utils/project-export/import.server'
import { getUser } from '~/utils/session.server'

const RequestSchema = z.discriminatedUnion('type', [...ImportRequestSchema.options, ...ExportImportRequestSchema.options])

/** A missing field or an unknown step: what a page loaded before an update sends. */
const isFromOlderPage = ({ code, message }: z.core.$ZodIssue) =>
	code === 'invalid_union' || (code === 'invalid_type' && message.endsWith('received undefined'))

// Resource route: /tracker/new posts a Pivotal or full-export import here one chunk at a time, since one Worker invocation can't insert thousands of stories
export const action = async ({ request, context }: ActionFunctionArgs) => {
	const user = await getUser(request, context)
	if (!user) return Response.json({ error: 'Your session ended. Log in and import again.' }, { status: 401 })

	let input: z.infer<typeof RequestSchema>
	try {
		input = await deserialise(request, RequestSchema)
	} catch (error) {
		const issue = error instanceof z.ZodError ? error.issues[0] : undefined
		if (issue && isFromOlderPage(issue)) {
			const error = 'opentracker was updated while this page was open. Reload the page and import the file again.'
			return Response.json({ error }, { status: 400 })
		}
		const message = issue ? `${issue.path.join('.') || 'request'}: ${issue.message}` : 'The import request could not be read.'
		return Response.json({ error: message }, { status: 400 })
	}

	const prisma = getPrisma({ context })
	const secret = contextToBackendConfig(context).sessionSecret
	try {
		switch (input.type) {
			case 'start':
				return Response.json(await startImport(prisma, user.id, input, secret))
			case 'stories':
				return Response.json(
					await importStories(prisma, user.id, input.projectId, input.stories, { secret, token: input.importToken }),
				)
			case 'epics':
				return Response.json(
					await importEpics(prisma, user.id, input.projectId, input.epics, { secret, token: input.importToken }),
				)
			case 'blockers':
				return Response.json(
					await importBlockers(prisma, user.id, input.projectId, input.blockers, { secret, token: input.importToken }),
				)
			case 'startExport':
				return Response.json(await startExportImport(prisma, user.id, input, secret))
			case 'exportStories':
				return Response.json(
					await importExportStories(prisma, user, input.projectId, input.stories, { secret, token: input.importToken }),
				)
			case 'abort':
				await abortImport(prisma, user.id, input.projectId, { secret, token: input.importToken })
				return Response.json({ ok: true })
		}
	} catch (error) {
		if (error instanceof ImportNotFoundError) return Response.json({ error: error.message }, { status: 404 })
		if (error instanceof ImportRejectedError) return Response.json({ error: error.message }, { status: 400 })
		console.error('Pivotal import failed', error)
		return Response.json({ error: 'Saving the import failed. Try again.' }, { status: 500 })
	}
}
