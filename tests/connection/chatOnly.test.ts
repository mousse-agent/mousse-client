import { describe, expect, it } from 'vitest'
import { fencedBlocks, replyWords, showChatOnly, withoutChatOnly } from '../../src/connection/chatOnly'
import { parseBotMessage } from '../../src/connection/bots'
import { splitSpeakParts } from '../../src/connection/speech'
import { toChatItem } from '../../src/connection/timelineItems'
import type { DesktopMessage } from '../../src/connection/threadProjection'

const EMAIL = '**Subject:** Friday\n\nHi Sam,\n\n- Lunch at one\n- Bring the plans\n\n---\n\nThanks'
const REPLY = `I've put the email in chat.\n\n\`\`\`chat-only\n${EMAIL}\n\`\`\`\n\nWant me to send it?`

// The rows below are the desktop's (mousse/tests/chatOnly.test.ts): both apps read the same format.
interface Row {
  name: string
  reply: string
  shown: string
  /** What voice mode says, as one line. */
  said: string
}

const CODE = '```sh\nsecret run\n```'
const ROWS: Row[] = [
  { name: 'a block after a sentence', reply: "It's in chat.\n\n```chat-only\n**Subject:** secret\n```\n\nAnything else?", shown: "It's in chat.\n\n**Subject:** secret\n\nAnything else?", said: "It's in chat. Anything else?" },
  { name: 'any letter case', reply: 'Hi.\n\n```Chat-ONLY\nsecret\n```', shown: 'Hi.\n\nsecret', said: 'Hi.' },
  { name: 'words after the label', reply: 'Hi.\n\n``` chat-only email\nsecret\n```', shown: 'Hi.\n\nsecret', said: 'Hi.' },
  { name: 'tildes, with backticks inside', reply: `Hi.\n\n~~~chat-only\n${CODE}\n~~~\n\nBye.`, shown: `Hi.\n\n${CODE}\n\nBye.`, said: 'Hi. Bye.' },
  { name: 'three spaces before the fence', reply: 'Hi.\n\n   ```chat-only\n   secret\n     more secret\n   ```\n\nBye.', shown: 'Hi.\n\nsecret\n  more secret\n\nBye.', said: 'Hi. Bye.' },
  { name: 'a longer outer fence with a code block inside', reply: `Hi.\n\n\`\`\`\`chat-only\nsecret\n\n${CODE}\n\nsecret end\n\`\`\`\`\n\nBye.`, shown: `Hi.\n\nsecret\n\n${CODE}\n\nsecret end\n\nBye.`, said: 'Hi. Bye.' },
  { name: 'a longer closing fence', reply: 'Hi.\n\n```chat-only\nsecret\n`````\n\nBye.', shown: 'Hi.\n\nsecret\n\nBye.', said: 'Hi. Bye.' },
  { name: 'a line of the other fence kind does not close it', reply: 'Hi.\n\n```chat-only\nsecret\n~~~\nsecret\n~~~\n```\n\nBye.', shown: 'Hi.\n\nsecret\n~~~\nsecret\n~~~\n\nBye.', said: 'Hi. Bye.' },
  { name: 'never closed: it runs to the end', reply: 'Hi.\n\n```chat-only\nsecret\n\nsecret end', shown: 'Hi.\n\nsecret\n\nsecret end', said: 'Hi.' },
  { name: 'a fence left open inside ends with the block', reply: 'Hi.\n\n````chat-only\n```sh\nsecret\n````\n\nBye.', shown: 'Hi.\n\n```sh\nsecret\n```\n\nBye.', said: 'Hi. Bye.' },
  { name: 'no blank lines around it', reply: 'Hi.\n```chat-only\nsecret\n```\nBye.', shown: 'Hi.\n\nsecret\n\nBye.', said: 'Hi. Bye.' },
  { name: 'two blocks', reply: 'One.\n\n```chat-only\nsecret\n```\n\nTwo.\n\n~~~chat-only\nsecret\n~~~', shown: 'One.\n\nsecret\n\nTwo.\n\nsecret', said: 'One. Two.' },
  { name: 'Windows line endings', reply: 'Hi.\r\n\r\n```chat-only\r\nsecret\r\n```\r\n\r\nBye.', shown: 'Hi.\r\n\r\nsecret\r\n\r\nBye.', said: 'Hi. Bye.' },
  { name: 'a reply that is only a block', reply: '```chat-only\nsecret\n```', shown: 'secret', said: '' },
  { name: 'an empty block', reply: 'Hi.\n\n```chat-only\n```\n\nBye.', shown: 'Hi.\n\n\nBye.', said: 'Hi. Bye.' }
]

/** Not a `chat-only` block: shown and spoken as before. */
const UNCHANGED: Array<[string, string]> = [
  ['another label that starts the same', 'Hi.\n\n```chat-only-notes\nsecret\n```'],
  ['an example of the format inside a longer code block', 'Hi.\n\n````md\n```chat-only\nsecret\n```\n````\n\nBye.'],
  ['the label in a sentence', 'Use `chat-only` for it, or ```chat-only``` inline.'],
  ['four spaces before it', 'Hi.\n\n    ```chat-only\n    secret\n    ```'],
  ['two backticks', 'Hi.\n\n``chat-only\nsecret\n``']
]

describe('chat-only text', () => {
  it('shows the block as the rest of the reply and leaves it out of what is said', () => {
    expect(replyWords(REPLY)).toEqual({
      text: `I've put the email in chat.\n\n${EMAIL}\n\nWant me to send it?`,
      voiceText: "I've put the email in chat.\n\nWant me to send it?",
    })
  })

  it('leaves other replies as they are', () => {
    for (const text of ['Hello.', 'Run this:\n\n```sh\nnpm test\n```\n', 'Say ```chat-only``` in line.', '```chat-only-ish\nx\n```', '````md\n```chat-only\nx\n```\n````'])
      expect(replyWords(text)).toEqual({ text })
  })

  it.each(ROWS)('$name: shown as its text, never said', ({ reply, shown, said }) => {
    expect(replyWords(reply).text).toBe(shown)
    expect(replyWords(reply).voiceText?.replace(/\s+/g, ' ').trim()).toBe(said)
  })

  it.each(UNCHANGED)('%s: left as it is', (_name, reply) => {
    expect(replyWords(reply)).toEqual({ text: reply })
    expect(withoutChatOnly(`${reply}\n\nEnd.`)).toBe(`${reply}\n\nEnd.`)
  })

  it.each(ROWS)('$name: what is said only grows, and no fence line shows, wherever the reply is cut', ({ reply, shown }) => {
    const lines = shown.split(/\r?\n/)
    let before = ''
    for (let length = 0; length <= reply.length; length++) {
      const part = reply.slice(0, length)
      const { text, voiceText = text } = replyWords(part, true)
      expect(voiceText.startsWith(before), `after ${JSON.stringify(part)}`).toBe(true)
      expect(voiceText, `after ${JSON.stringify(part)}`).not.toMatch(/secret|Subject|chat-only|[`~]/i)
      before = voiceText
      // A line of fence characters that no line of the finished text starts with is the block's own.
      const fences = text.split(/\r?\n/).filter((line) => /^ *[`~]/.test(line) && !lines.some((whole) => whole.startsWith(line)))
      expect(fences, `after ${JSON.stringify(part)}`).toEqual([])
    }
    // The finished reply goes on from what was already said.
    const { voiceText = '' } = replyWords(reply)
    expect(voiceText.startsWith(before)).toBe(true)
  })

  it('shows an ordinary code block as it is written, once its label differs', () => {
    expect(showChatOnly('Hi.\n\n```ts', { live: true })).toBe('Hi.\n\n```ts')
    expect(replyWords('Hi.\n\n```ts\nconst a', true)).toEqual({ text: 'Hi.\n\n```ts\nconst a' })
  })

  it('finds blocks closed only by the same fence, at least as long', () => {
    const text = 'a\n````x y\n```\n~~~~\n````\nb'
    expect(fencedBlocks(text).map((block) => [block.closed, text.slice(block.bodyStart, block.bodyEnd), text.slice(block.end)])).toEqual([[true, '```\n~~~~\n', 'b']])
  })

  it('cuts long text without spaces only where it must', () => {
    const parts = splitSpeakParts(`${'word '.repeat(50)}end`, 40)
    expect(parts.join(' ')).toBe(`${'word '.repeat(50)}end`)
  })
})

describe('chat-only text in messages', () => {
  const message = (fields: Partial<DesktopMessage>): DesktopMessage => ({ id: 'm1', role: 'assistant', content: REPLY, timestamp: '2026-12-22T10:00:00.000Z', ...fields }) as DesktopMessage

  it('is told apart in a thread reply, not in the person’s own message', () => {
    expect(toChatItem(message({}))).toMatchObject({ text: replyWords(REPLY).text, voiceText: replyWords(REPLY).voiceText })
    expect(toChatItem(message({ content: 'Plain.' }))).not.toHaveProperty('voiceText')
    const own = toChatItem(message({ role: 'user' }))
    expect(own?.text).toBe(REPLY)
    expect(own).not.toHaveProperty('voiceText')
  })

  it('is told apart around an applet still being written', () => {
    const item = toChatItem(message({ streaming: true, content: `${REPLY}\n\n\`\`\`mousse-applet\n{"a"` }))
    expect(item?.parts).toEqual([{ type: 'text', text: `${replyWords(REPLY).text}\n\n` }, { type: 'applet-pending' }])
    expect(item?.voiceText?.trimEnd()).toBe(replyWords(REPLY).voiceText)
  })

  it.each([
    ['after a block, with spaces before it', '```chat-only\nDraft\n```\n\n  Hello there. Next one.'],
    ['with no block, after extra blank lines', '\n\nHello.\n\n\n\nNext one.'],
  ])('keeps the words already being said when an applet starts: %s', (_name, content) => {
    const said = (text: string) => { const item = toChatItem(message({ streaming: true, content: text }))!; return item.voiceText ?? item.text }
    expect(said(`${content}\n\n\`\`\`mousse-applet\n{"a"`).startsWith(said(content))).toBe(true)
  })

  it('keeps the place of a bot message’s card fallback', () => {
    const fallback = '\n\nBackground: Wait for deploy'
    const row = { seq: 1, id: 'b1', at: '2026-12-22T10:00:00.000Z', author: 'bot', kind: 'text', text: REPLY + fallback, plainFrom: REPLY.length, chips: [] }
    const bot = parseBotMessage(row)!
    expect(bot.text.slice(0, bot.plainFrom)).toBe(replyWords(REPLY).text)
    expect(bot.text.slice(bot.plainFrom)).toBe(fallback)
    expect(bot.voiceText).not.toContain('Subject')
    expect(parseBotMessage({ ...row, author: 'owner' })?.text).toBe(REPLY + fallback)
  })
})
