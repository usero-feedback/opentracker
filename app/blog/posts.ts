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
export const posts: BlogPost[] = []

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
