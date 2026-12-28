import { needsSystemConsent } from './groupPermissions'

/**
 * Before some changes the phone asks for the person's face, finger or screen lock (`MousseConsent`, native). That prompt
 * makes the app inactive for a moment, which is no return to the app: what the person is changing stays as it is.
 */
let asking = 0
/** The prompt is gone a moment before the app is told that it is active again. */
const AFTER_MS = 1000
const ended = new Set<() => void>()

/**
 * The phone's own calls that always need the person, besides the Group's (`needsSystemConsent`, a copy of the desktop's):
 * trusting a private server. Its review (`groups.server.review`) only reads, and needs nothing.
 */
export const PHONE_CONSENT_METHODS: ReadonlySet<string> = new Set(['groups.server.trust'])

/** Whether the native side will ask before it sends this. It decides on its own; the page only waits for it. */
export const needsConsent = (method: string, input: unknown) => PHONE_CONSENT_METHODS.has(method) || needsSystemConsent(method, input)
export const isConfirming = () => asking > 0

export async function confirming<T>(request: () => Promise<T>): Promise<T> {
  asking += 1
  try {
    return await request()
  } finally {
    setTimeout(() => {
      asking -= 1
      if (!asking) for (const listener of [...ended]) listener()
    }, AFTER_MS)
  }
}
export const onConfirmed = (listener: () => void) => {
  ended.add(listener)
  return () => { ended.delete(listener) }
}
