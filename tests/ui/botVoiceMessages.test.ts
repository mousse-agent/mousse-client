// What voice chat is given of a bot's chat while the computer sends it: each reply as it is written, and once.
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { BotChatMessage } from '../../src/connection/bots'
import { FollowedBot, type BotChatShown } from '../../src/connection/followedBot'
import type { LiveBatch } from '../../src/net/live'
import { botVoiceMessages } from '../../src/ui/bots/botVoiceMessages'

const at = '2026-12-28T10:00:00.000Z'
const row = (turn?: string) => ({ id: 'b1', name: 'Scout', state: 'idle', stateText: '', unread: 0, createdAt: at, work: [], threads: [], last: { text: 'x', at, author: 'bot' }, ...(turn ? { chat: { activationId: turn } } : {}) })
const message = (seq: number, author: 'owner' | 'bot', text: string, turn = 'a1') => ({ seq, id: `m${seq}`, at, author, kind: 'text', text, chips: [], activationId: turn }) as unknown as BotChatMessage

function chat() {
  const bot = new FollowedBot('b1')
  let shown!: BotChatShown
  bot.add((next) => { shown = next })
  const apply = (batch: object) => bot.apply({ at: { run: 'r', seq: 1 }, ...batch } as unknown as LiveBatch)
  const change = (type: string, data: object) => apply({ changes: [{ type, data: { botId: 'b1', ...data } }] })
  return {
    full: (messages: BotChatMessage[], turn?: string, replies: object[] = []) => apply({ full: { bot: row(turn), page: { messages }, replies } }),
    turn: (turn?: string) => change('bots.changed', { bot: row(turn) }),
    writes: (messageId: string, text: string, extra: object = {}) => change('bots.reply', { messageId, role: 'assistant', text, added: false, ...extra }),
    posts: (posted: BotChatMessage) => change('bots.message', { message: posted }),
    /** The bot's words after the owner's last message, as voice chat has them: the id, the words, and whether they are whole. */
    heard: () => {
      const all = botVoiceMessages(shown.messages ?? [], [], shown.lines)
      return all.slice(all.map((each) => each.mine === true).lastIndexOf(true) + 1).map(({ id, text, final }) => [id, text.trim(), final === true])
    }
  }
}

describe('what voice chat says of a bot', () => {
  it('says words as they are written, and the posted reply is the same one', () => {
    const { full, writes, posts, turn, heard } = chat()
    full([message(1, 'owner', 'Coffee after four?')], 'a1')
    writes('t1', 'I would skip it.')
    expect(heard()).toEqual([['t1', 'I would skip it.', false]])
    writes('t1', 'I would skip it. Go for decaf.')
    posts(message(2, 'bot', 'I would skip it. Go for decaf.'))
    turn()
    expect(heard()).toEqual([['t1', 'I would skip it. Go for decaf.', true]])
  })

  it('keeps a line written before a tool, whether more follows or it is the reply', () => {
    const { full, writes, posts, heard } = chat()
    full([message(1, 'owner', 'I had a banana.')], 'a1')
    writes('t1', 'Adding it now.')
    // The turn's end with nothing to add, as the computer sends it to a phone.
    writes('t2', '')
    posts(message(2, 'bot', 'Adding it now.'))
    expect(heard()).toEqual([['t1', 'Adding it now.', true]])
    const more = chat()
    more.full([message(1, 'owner', 'I had a banana.')], 'a1')
    more.writes('t1', 'Adding it now.')
    more.writes('t2', 'That makes 40 grams.')
    more.posts(message(2, 'bot', 'That makes 40 grams.'))
    expect(more.heard()).toEqual([['t1', 'Adding it now.', true], ['t2', 'That makes 40 grams.', true]])
  })

  it('goes on with the same reply after the link dropped, also when it was posted meanwhile', () => {
    const { full, writes, heard } = chat()
    const asked = message(1, 'owner', 'Coffee after four?')
    full([asked], 'a1')
    writes('t1', 'I would')
    full([asked], 'a1', [{ messageId: 't1', role: 'assistant', text: 'I would skip it.', added: false }])
    expect(heard()).toEqual([['t1', 'I would skip it.', false]])
    full([asked, message(2, 'bot', 'I would skip it. Go for decaf.')])
    expect(heard()).toEqual([['t1', 'I would skip it. Go for decaf.', true]])
  })

  it('reads what was written when posting changed its words, and leaves out chat-only text', () => {
    const { full, writes, posts, heard } = chat()
    full([message(1, 'owner', 'The plan?')], 'a1')
    writes('t1', 'It is in [plan.md](plan.md). Read it first.')
    posts(message(2, 'bot', 'It is in plan.md. Read it first.'))
    expect(heard()).toEqual([['t1', 'It is in [plan.md](plan.md). Read it first.', true]])
    writes('t2', 'In chat.\n```chat-only\nDear Ana')
    expect(heard().at(-1)).toEqual(['t2', 'In chat.', false])
  })

  it('never says a reply to another bot, and puts words before what the owner wrote after them', () => {
    const { full, writes, posts, heard, turn } = chat()
    full([message(1, 'owner', 'Coffee?')], 'a1')
    writes('x1', 'Hello, other bot.', { botMessageActivationId: 'a9' })
    expect(heard()).toEqual([])
    writes('t1', 'I would skip it.')
    posts(message(2, 'owner', 'And tea?'))
    expect(heard()).toEqual([])
    turn('a2')
    writes('t2', 'Tea is fine.')
    expect(heard()).toEqual([['t2', 'Tea is fine.', false]])
  })
})
