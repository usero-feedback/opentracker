import { describe, expect, it } from 'vitest'
import fixture from '../../../e2e/fixtures/acme_web_20250320_0915.csv?raw'
import { chunkStories } from './chunks'
import { computeVelocity } from '../iterations'
import { importedProjectFields, ImportRequestSchema, placement } from './import.server'
import { buildImportPlan } from './mapping'
import { parsePivotalCsv } from './pivotal'

const NOW = new Date('2026-12-17T12:00:00Z')

describe('placement', () => {
	const calendar = { projectStart: new Date('2024-01-01T00:00:00Z'), iterationLength: 7 }

	it('keeps icebox stories out of every iteration', () => {
		expect(placement({ state: 'unscheduled', acceptedAt: null }, calendar, NOW)).toEqual({ iteration: null, acceptedAt: null })
	})

	it('puts work in progress in the current iteration', () => {
		// 2026-12-17 is day 1081 of a calendar starting 2024-01-01, so iteration 155
		expect(placement({ state: 'started', acceptedAt: null }, calendar, NOW)).toEqual({ iteration: 155, acceptedAt: null })
	})

	it('files accepted stories under the iteration they were accepted in', () => {
		const result = placement({ state: 'accepted', acceptedAt: '2025-02-27T00:00:00.000Z' }, calendar, NOW)
		expect(result.iteration).toBe(61)
		expect(result.acceptedAt?.toISOString()).toBe('2025-02-27T00:00:00.000Z')
	})

	it('accepts now when the export had no accept date', () => {
		expect(placement({ state: 'accepted', acceptedAt: null }, calendar, NOW)).toEqual({ iteration: 155, acceptedAt: NOW })
	})
})

describe('importedProjectFields', () => {
	const input = { projectStart: '2024-01-01T00:00:00.000Z', iterationLength: 7, velocity: 12 }

	it("sets Pivotal's average as the initial velocity, never a manual override", () => {
		const fields = importedProjectFields(input, NOW)
		expect(fields.velocity).toBe(12)
		expect(fields).not.toHaveProperty('velocityOverride')
	})

	it("starts the project on Pivotal's current iteration, keeping its weekday", () => {
		// Iteration 155 of a calendar starting Mon 2024-01-01 starts Mon 2026-12-14
		expect(importedProjectFields(input, NOW).createdAt?.toISOString()).toBe('2026-12-14T00:00:00.000Z')
	})

	it('leaves the defaults when the export has no calendar or velocity', () => {
		expect(importedProjectFields({ projectStart: null, iterationLength: null, velocity: null }, NOW)).toEqual({
			createdAt: undefined,
			iterationLength: undefined,
			velocity: undefined,
		})
	})

	it("keeps imported accepts out of the project's own velocity", () => {
		const { createdAt, velocity } = importedProjectFields(input, NOW)
		if (!createdAt || !velocity) throw new Error('expected a calendar and velocity')
		const history = [{ points: 40, acceptedAt: new Date('2026-12-01T00:00:00Z') }]
		const later = new Date('2027-01-20T00:00:00Z')
		const options = { projectStart: createdAt, lengthDays: 7, now: later, initialVelocity: velocity }
		expect(computeVelocity(history, options)).toBe(12)
	})
})

describe('ImportRequestSchema', () => {
	const plan = buildImportPlan(parsePivotalCsv(fixture), NOW)

	it('accepts what the client sends for a real export', () => {
		const start = {
			type: 'start',
			name: 'acme web',
			projectStart: plan.projectStart,
			iterationLength: plan.iterationLength,
			velocity: plan.velocity,
			labels: plan.labels,
		}
		expect(ImportRequestSchema.safeParse(start).success).toBe(true)
		for (const stories of chunkStories(plan.stories)) {
			expect(ImportRequestSchema.safeParse({ type: 'stories', projectId: 'p1', importToken: 't', stories }).success).toBe(true)
			expect(ImportRequestSchema.safeParse({ type: 'stories', projectId: 'p1', stories }).success).toBe(false)
		}
		expect(ImportRequestSchema.safeParse({ type: 'abort', projectId: 'p1', importToken: 't' }).success).toBe(true)
		expect(ImportRequestSchema.safeParse({ type: 'abort', projectId: 'p1' }).success).toBe(false)
	})

	it('rejects a release with points, an unknown state and an empty chunk', () => {
		const [story] = plan.stories
		const bad = [
			{ ...story, type: 'release', points: 2 },
			{ ...story, state: 'doing' },
		]
		for (const s of bad)
			expect(ImportRequestSchema.safeParse({ type: 'stories', projectId: 'p1', importToken: 't', stories: [s] }).success).toBe(
				false,
			)
		expect(ImportRequestSchema.safeParse({ type: 'stories', projectId: 'p1', importToken: 't', stories: [] }).success).toBe(false)
	})

	it('rejects a chunk over the D1 query budget', () => {
		const many = Array.from({ length: 3000 }, () => plan.stories[0])
		expect(ImportRequestSchema.safeParse({ type: 'stories', projectId: 'p1', importToken: 't', stories: many }).success).toBe(
			false,
		)
	})
})
