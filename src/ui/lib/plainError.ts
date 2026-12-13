// A failure in words for a person: one line, and never the computer's internal ids (a run, an ordinal), which mean
// nothing to them. A message that names one is replaced by a calm line.
import { errorMessage } from '../hooks/useAsync'

const INTERNAL_ID = /\brun:[\w-]+:|:ordinal:\d/

export const COULD_NOT_TAKE_IT = 'The computer couldn’t take that just now. Try again in a moment.'

export function plainErrorMessage(cause: unknown): string {
  const text = errorMessage(cause)
  if (INTERNAL_ID.test(text)) return COULD_NOT_TAKE_IT
  return text.split('\n').map((line) => line.trim()).find(Boolean) ?? COULD_NOT_TAKE_IT
}
