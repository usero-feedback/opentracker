import type { LoaderFunctionArgs } from 'react-router'
import { postMarkdownResponse } from '~/blog/content.server'

// The raw markdown of a post at /blog/<slug>.md, for agents and readers that prefer text.
export function loader({ params }: LoaderFunctionArgs) {
	return postMarkdownResponse(params.slug ?? '')
}
