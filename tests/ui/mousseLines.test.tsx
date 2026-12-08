import { describe, expect, it } from 'vitest'
import { toChatItem } from '../../src/connection/timelineItems'
import type { DesktopMessage } from '../../src/connection/threadProjection'

const line = (fields: Partial<DesktopMessage> & Record<string, unknown>): DesktopMessage =>
  ({ id: 'l1', role: 'system', content: '', timestamp: '2026-12-08T10:00:00.000Z', ...fields }) as DesktopMessage

describe("Mousse's own lines", () => {
  it('keeps the notes it writes for agents out of the transcript, as the desktop does', () => {
    const launched = line({
      content: 'Created thread «Direct QUIC» (724dcd95-8123-4242-8db1-415de432900f) in project 0d7e889a-3f90-47fd-897a-45f17c545510: claude / opus (high reasoning), full mode, a worktree of its own, first message sent.',
      launchedThread: { threadId: '724dcd95-8123-4242-8db1-415de432900f' },
    })
    expect(toChatItem(launched)).toBeUndefined()
    expect(toChatItem(line({ content: 'Changed by an agent in thread «Reply images» (ecc23b99-0c1e-424f-a3df-c53501e156e4): sent a note' }))).toBeUndefined()
  })

  it('still shows a failed turn, shared secrets, warnings and turn ends', () => {
    expect(toChatItem(line({ content: 'The reply failed', error: { message: 'Provider down' } }))).toMatchObject({ role: 'system', status: 'error' })
    expect(toChatItem(line({ content: 'Shared API_KEY', secretShare: { shareId: 's', names: ['API_KEY'] } }))).toMatchObject({ role: 'system', text: 'Shared API_KEY' })
    expect(toChatItem(line({ content: 'Careful', kind: 'warning' }))).toMatchObject({ kind: 'warning' })
    expect(toChatItem(line({ content: 'Turn stopped.' }))).toMatchObject({ turnEnd: { cause: 'user' } })
  })
})
