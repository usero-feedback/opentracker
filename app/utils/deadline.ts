import { z } from 'zod'

/** A release's deadline as it is stored: YYYY-MM-DD. */
export const deadlineArg = z.iso.date('Use a YYYY-MM-DD date.')
