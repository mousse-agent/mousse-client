// @vitest-environment node
import { describe, expect, it } from 'vitest'

describe('a bot’s files folder from the phone', () => {
  it('throws when the computer’s versions couldn’t be read, and lists once they can; only a real answer says not offered', async () => {
    const { SessionBots } = await import('../../src/connection/bots')
    let infoFails = true
    const rpc = async (method: string) => {
      if (method === 'net.info') {
        if (infoFails) throw new Error('deadline_exceeded')
        return { bots: { 'bots.files.list': 1 } }
      }
      if (method === 'bots.files.list') return { entries: [{ name: 'inbox', kind: 'directory' }] }
      return {}
    }
    const bots = new SessionBots(rpc)
    await expect(bots.folder('b1')).rejects.toThrow()
    infoFails = false
    expect(await bots.folder('b1')).toEqual({ entries: [{ name: 'inbox', kind: 'directory' }] })
    const older = new SessionBots(async (method: string) => (method === 'net.info' ? { bots: {} } : {}))
    expect(await older.folder('b1')).toBeUndefined()
  })
})
