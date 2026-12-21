import { z } from 'zod'

/** A release's deadline as it is stored: YYYY-MM-DD. */
export const deadlineArg = z.iso.date('Use a YYYY-MM-DD date.')

/** Older versions saved deadlines such as 2026-02-31, which Date would quietly read as 3 March. */
export const isRealDate = (deadline: string): boolean => deadlineArg.safeParse(deadline).success
