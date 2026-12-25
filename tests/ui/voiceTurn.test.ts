import { describe, expect, it, vi } from 'vitest'
import { pendingQuestionsOf } from '../../src/connection/timelineItems'
import { replyWaits, sendVoiceTurn, threadVoiceMessages } from '../../src/ui/speech/voiceTurn'
import type { ChatItem } from '../../src/connection/types'

function target(steering: boolean) {
  return { steering, steer: vi.fn(async () => true), send: vi.fn(async () => true) }
}

describe('a voice chat turn in a thread', () => {
  it('is sent marked spoken, which also queues it while a reply runs in queue mode', async () => {
    const queueMode = target(false)
    expect(await sendVoiceTurn('Hello there', queueMode)).toBe(true)
    expect(queueMode.send).toHaveBeenCalledWith('Hello there', { spoken: true })
    expect(queueMode.steer).not.toHaveBeenCalled()
  })

  it('steers the running reply marked spoken in steer mode, as typed text would', async () => {
    const steerMode = target(true)
    expect(await sendVoiceTurn('Make it shorter', steerMode)).toBe(true)
    expect(steerMode.steer).toHaveBeenCalledWith('Make it shorter', { spoken: true })
    expect(steerMode.send).not.toHaveBeenCalled()
  })
})

describe('whether a reply waits for the person', () => {
  const asked = (more: object) => pendingQuestionsOf([{ requestId: 'q1', questions: [{ id: 'pick', prompt: 'Which one?', options: [{ id: 'a', label: 'Alpha' }] }], ...more }], 't1')!

  it('does for an approval or question, a secret it asked for, and a pause', () => {
    expect(replyWaits({ phase: 'tool_running', questions: asked({}) })).toBe(true)
    expect(replyWaits({ phase: 'awaiting_input', questions: [] })).toBe(true)
    expect(replyWaits({ phase: 'paused', questions: [] })).toBe(true)
  })

  it('does not while the agent works on beside a question it asked without waiting', () => {
    expect(replyWaits({ phase: 'thinking', questions: [] })).toBe(false)
    expect(replyWaits({ phase: 'tool_running', questions: asked({ wait: false }) })).toBe(false)
    expect(replyWaits({ phase: 'tool_running', questions: [...asked({ wait: false }), ...asked({})] })).toBe(true)
  })
})

describe('which replies voice chat takes for finished', () => {
  const reply = (extra: Partial<ChatItem>): ChatItem => ({ id: 'a1', role: 'assistant', text: 'It passed.', createdAt: 0, ...extra })
  it.each<[string, Partial<ChatItem>, boolean, boolean]>([
    ['one written to its end', { status: 'done' }, true, true],
    ['one still being written', { status: 'streaming' }, true, false],
    ['one cut short by a stop', { status: 'done', incomplete: true }, true, false],
    ['one that failed', { status: 'error' }, true, false],
    // A copy kept on the phone calls a half written reply done.
    ['one from the phone\'s own copy, before the computer answers', { status: 'done' }, false, false],
  ])('%s', (_what, extra, current, final) => {
    expect(threadVoiceMessages([reply(extra)], current)[0]!.final).toBe(final || undefined)
  })
})

describe('what voice chat follows of a thread', () => {
  const item = (id: string, role: ChatItem['role'], text: string, extra: Partial<ChatItem> = {}): ChatItem => ({ id, role, text, createdAt: 0, ...extra })

  it('keeps the person\'s messages and the replies, marks notices from Mousse as no one\'s, and leaves out thinking, tools and turn ends', () => {
    const items = [
      item('u1', 'user', 'Check the build'),
      item('t1', 'assistant', 'thinking about it', { kind: 'thinking' }),
      item('a1', 'assistant', 'Started a check.'),
      item('n1', 'user', 'Background task finished.', { notice: { background: [{ taskId: 'b1' }] } }),
      item('n2', 'user', '<mousse_notice kind="subagent_result">Done.</mousse_notice>'),
      item('tool', 'assistant', '', { kind: 'tool' }),
      item('a2', 'assistant', 'It passed.\n\n```chat-only\nlog\n```', { voiceText: 'It passed.' }),
      item('end', 'assistant', '', { turnEnd: { cause: 'user' } }),
      item('s1', 'user', 'Also the tests', { steered: true }),
    ]
    expect(threadVoiceMessages(items)).toEqual([
      { id: 'u1', text: 'Check the build', mine: true },
      { id: 'a1', text: 'Started a check.' },
      { id: 'n1', text: '', notice: true },
      { id: 'n2', text: '', notice: true },
      { id: 'a2', text: 'It passed.' },
      { id: 's1', text: 'Also the tests', mine: true },
    ])
  })
})
