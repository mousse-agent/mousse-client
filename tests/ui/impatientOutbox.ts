import { vi } from 'vitest'
import { codeOf, isSilence } from '../../src/ui/groups/problems'
import type { Request, Send } from '../../src/ui/groups/contract'

/**
 * The outbox of Group messages without its quiet tries (`groupOutbox.test.ts` has those): one that fails says so at once.
 * With no answer at all a message waits for as long as it takes, so there the server is asked again, and is busy.
 * For a test of what follows: `vi.mock('../../src/ui/groups/groupOutbox', () => import('./impatientOutbox'))`.
 */
const real = await vi.importActual<typeof import('../../src/ui/groups/groupOutbox')>('../../src/ui/groups/groupOutbox')
export const { PASSING, pauses } = real
export const createGroupOutbox: typeof real.createGroupOutbox = port => {
  const unheard = new Set<string>()
  const outbox = real.createGroupOutbox({
    ...port,
    link(slot) {
      const link = port.link(slot)
      return link && { ...link, request: (async (method: string, input: Send) => {
        if (method !== 'groups.send') return link.request(method as 'groups.send', input)
        if (unheard.delete(input.clientMessageId)) throw { code: 'busy' }
        try {
          return await link.request(method, input)
        } catch (reason) {
          if (isSilence(codeOf(reason))) {
            unheard.add(input.clientMessageId)
            // Once it rests before its next try.
            void (async () => { for (let turn = 0; turn < 10; turn++) await undefined; outbox.wake() })()
          }
          throw reason
        }
      }) as Request }
    },
  }, 0)
  return outbox
}
