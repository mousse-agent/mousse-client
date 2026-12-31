import { vi } from 'vitest'

/**
 * The outbox of Group messages without its quiet tries (`groupOutbox.test.ts` has those): one that fails says so at once.
 * For a test of what follows: `vi.mock('../../src/ui/groups/groupOutbox', () => import('./impatientOutbox'))`.
 */
const real = await vi.importActual<typeof import('../../src/ui/groups/groupOutbox')>('../../src/ui/groups/groupOutbox')
export const createGroupOutbox: typeof real.createGroupOutbox = port => real.createGroupOutbox(port, 0)
