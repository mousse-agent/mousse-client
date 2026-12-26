import { expect, it, vi } from 'vitest'
import { details } from '../../src/ui/groups/GroupSheet'
import type { Request } from '../../src/ui/groups/contract'
import { atlas } from './atlas'

it('asks for each bot\'s shared look with the Group\'s details, so a channel shows the bots\' faces', async () => {
  const group = { ...atlas(), bots: atlas().bots.map(bot => ({ ...bot, look: 'v1|teal|none|mouse|pill|auto' })) }
  const request = vi.fn(async (_method: string, _input: unknown) => group)
  const read = await details(request as unknown as Request, group, { groupId: 'atlas' })
  expect(request).toHaveBeenCalledWith('groups.info', { groupId: 'atlas', includeLook: true })
  expect(read.group.bots[0]!.look).toBe('v1|teal|none|mouse|pill|auto')
})
