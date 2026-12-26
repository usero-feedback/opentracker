import { z } from 'zod'
import { idChunks } from '~/utils/id-chunks'

/** The most stories one request may ask about. */
export const DESCRIPTIONS_PER_REQUEST = 50

/** A description and the version of its story it belongs to: the updatedAt, which every write of a description moves. */
const StoryDescription = z.object({ id: z.string(), version: z.number(), text: z.string() })
export type StoryDescription = z.infer<typeof StoryDescription>
export type Wanted = Pick<StoryDescription, 'id' | 'version'>

const Answer = z.object({ descriptions: z.array(StoryDescription) })

// Long enough to gather a screen of cards, or what a scroll went past
const GATHER_MS = 100
const REQUESTS_AT_ONCE = 2
const GIVE_UP_MS = 20_000

type Ask = (ids: readonly string[]) => Promise<StoryDescription[]>

export async function fetchDescriptions(projectId: string, ids: readonly string[]): Promise<StoryDescription[]> {
	const query = new URLSearchParams(ids.map(id => ['story', id]))
	const res = await fetch(`/tracker/${projectId}/descriptions?${query}`, { signal: AbortSignal.timeout(GIVE_UP_MS) })
	if (!res.ok) throw new Error(`Descriptions answered ${res.status}`)
	return Answer.parse(await res.json()).descriptions
}

/** Each open board's, by project, for a load that brings some along with it. */
export const openDescriptions = new Map<string, Descriptions>()

/** The descriptions a board has loaded so far, as the board itself is sent without them. Only ever filled in the browser. */
export class Descriptions {
	private kept = new Map<string, StoryDescription>()
	/** For cards on screen: gathered for the next request, and asked for */
	private gathered = new Map<string, Wanted>()
	private asked = new Map<string, Wanted>()
	/** Requests on their way, and those to copy stories, which take turns with the cards */
	private sending = 0
	private copies: Array<() => Promise<void>> = []
	private timer: ReturnType<typeof setTimeout> | undefined
	/** For opened stories, which wait for no turn */
	private loading = new Map<string, { version: number; done: Promise<void> }>()
	private failed = new Set<string>()
	private listeners = new Set<() => void>()
	/** Moves with every change */
	revision = 0

	constructor(private ask: Ask) {}

	get(id: string): StoryDescription | undefined {
		return this.kept.get(id)
	}

	/** Whether what is kept is at least as new as this. */
	isCurrent({ id, version }: Wanted): boolean {
		return (this.kept.get(id)?.version ?? -Infinity) >= version
	}

	/** An opened story's load failed, and nothing has brought its text since. */
	hasFailed(id: string): boolean {
		return this.failed.has(id)
	}

	/** Its card has closed, so opening it again starts afresh. */
	forgetFailure(id: string): void {
		this.failed.delete(id)
	}

	/** Answers can arrive out of order, so an older one never replaces a newer. */
	keep(...descriptions: StoryDescription[]): void {
		const news = descriptions.filter(d => (this.kept.get(d.id)?.version ?? -Infinity) < d.version)
		if (news.length === 0) return
		for (const description of news) {
			this.kept.set(description.id, description)
			this.failed.delete(description.id)
		}
		this.changed()
	}

	/** A card came on screen. Soon, a screenful at a time; a failure is silent, and seeing or opening it asks again. */
	want(story: Wanted): void {
		const isAsked = (this.asked.get(story.id)?.version ?? -Infinity) >= story.version
		if (this.isCurrent(story) || isAsked) return
		this.gathered.set(story.id, story)
		this.sendSoon()
	}

	/** Loads an opened story's now, ahead of all others. Whether it is here afterwards. */
	async load(story: Wanted): Promise<boolean> {
		if (this.isCurrent(story)) return true
		const { id, version } = story
		if ((this.loading.get(id)?.version ?? -Infinity) < version) this.loading.set(id, { version, done: this.loadNow(story) })
		await this.loading.get(id)?.done
		return this.isCurrent(story)
	}

	/** Loads these to copy them, giving up at the first request that fails. Whether every one of them is here afterwards. */
	async loadAll(stories: readonly Wanted[]): Promise<boolean> {
		let hasFailed = false
		const missing = stories.filter(story => !this.isCurrent(story))
		const turns = idChunks(missing, DESCRIPTIONS_PER_REQUEST).map(
			chunk =>
				new Promise<void>(done => {
					this.copies.push(async () => {
						if (!hasFailed) hasFailed = !(await this.fetch(chunk))
						done()
					})
				}),
		)
		this.send()
		await Promise.all(turns)
		return stories.every(story => this.isCurrent(story))
	}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener)
		return () => this.listeners.delete(listener)
	}

	/** The board has gone; nothing more is asked for its cards. */
	stop(): void {
		clearTimeout(this.timer)
		this.timer = undefined
		this.gathered.clear()
	}

	private changed(): void {
		this.revision++
		for (const listener of this.listeners) listener()
	}

	/** Whether it was answered at all. */
	private async fetch(stories: readonly Wanted[]): Promise<boolean> {
		try {
			this.keep(...(await this.ask(stories.map(s => s.id))))
			return true
		} catch {
			return false
		}
	}

	private async loadNow(story: Wanted): Promise<void> {
		const { id, version } = story
		if (this.failed.delete(id)) this.changed()
		await this.fetch([story])
		// A later change may have asked again meanwhile
		if (this.loading.get(id)?.version !== version) return
		this.loading.delete(id)
		if (this.isCurrent(story)) return
		this.failed.add(id)
		this.changed()
	}

	private sendSoon(): void {
		this.timer ??= setTimeout(() => {
			this.timer = undefined
			this.send()
		}, GATHER_MS)
	}

	private send(): void {
		while (this.sending < REQUESTS_AT_ONCE) {
			const next = this.copies.shift() ?? this.nextBatch()
			if (!next) return
			this.sending++
			void next().finally(() => {
				this.sending--
				this.send()
			})
		}
	}

	private nextBatch(): (() => Promise<void>) | null {
		// The last ones seen are the likeliest still on screen
		const batch = [...this.gathered.values()].slice(-DESCRIPTIONS_PER_REQUEST)
		if (batch.length === 0) return null
		for (const story of batch) {
			this.gathered.delete(story.id)
			this.asked.set(story.id, story)
		}
		return async () => {
			await this.fetch(batch)
			for (const story of batch) if (this.asked.get(story.id) === story) this.asked.delete(story.id)
		}
	}
}
