import { z } from 'zod'

/** A release's deadline as it is stored: YYYY-MM-DD. */
export const deadlineArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date.')
