import type { Actor } from '~/utils/story-events.server'

const PREFIX = 'github:'

/** Whoever pushed or opened the pull request. Never matched to an account here: a login proves nothing about one. */
export function githubActor(login: string): Actor {
	return { userId: null, keyId: null, label: `${PREFIX}${login}` }
}

/** The GitHub login behind a change, or null when a person, key or import made it. */
export function githubLoginOf(actor: Actor): string | null {
	return actor.userId === null && actor.keyId === null && actor.label.startsWith(PREFIX) ? actor.label.slice(PREFIX.length) : null
}

export function githubName(login: string): string {
	return `${login} (GitHub)`
}

/** Whether a comment's author is a GitHub login; people's names here come from an email address, which can't end like this. */
export function isGitHubName(name: string): boolean {
	return name.endsWith(' (GitHub)')
}
