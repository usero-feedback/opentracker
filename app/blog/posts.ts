export type BlogPost = {
	slug: string
	title: string
	description: string
	// YYYY-MM-DD
	publishDate: string
	updatedDate?: string
	readMinutes: number
	author: string
}

// Newest first. The body of each post is app/blog/content/<slug>.md.
export const posts: BlogPost[] = [
	{
		slug: 'pivotal-tracker-csv-import',
		title: 'Moving off Pivotal Tracker: importing your CSV export',
		description:
			'opentracker can start a project from a Pivotal Tracker CSV export. What comes across, what changes, and what gets left behind.',
		publishDate: '2026-12-17',
		updatedDate: '2026-12-18',
		readMinutes: 3,
		author: 'Will Smith',
	},
	{
		slug: 'pivotal-tracker-alternatives',
		title: 'Pivotal Tracker alternatives in 2026',
		description:
			'LiteTracker, Velocity Tracker, BARD and the other Tracker successors, plus Shortcut, Linear, Jira and the open source clones, compared on planning iterations from velocity.',
		publishDate: '2026-12-17',
		updatedDate: '2026-12-18',
		readMinutes: 8,
		author: 'Will Smith',
	},
	{
		slug: 'open-source-pivotal-tracker',
		title: 'An open source Pivotal Tracker you can self-host',
		description:
			'opentracker is an MIT licensed rebuild of Pivotal Tracker that runs on Cloudflare Workers. How to run it, what matches Tracker and what is still missing.',
		publishDate: '2026-12-17',
		updatedDate: '2026-12-18',
		readMinutes: 4,
		author: 'Will Smith',
	},
	{
		slug: 'pivotal-tracker-velocity-iterations',
		title: 'How Pivotal Tracker velocity and iteration planning worked',
		description:
			'Tracker planned your iterations from the points you accepted. How velocity was calculated, how the backlog split itself into weeks, and how opentracker does it.',
		publishDate: '2026-12-17',
		updatedDate: '2026-12-18',
		readMinutes: 4,
		author: 'Will Smith',
	},
]

export function getPost(slug: string): BlogPost | undefined {
	return posts.find(post => post.slug === slug)
}

export function lastModified(post: BlogPost): string {
	return post.updatedDate ?? post.publishDate
}

export function formatPostDate(date: string): string {
	return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
		day: 'numeric',
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC',
	})
}
