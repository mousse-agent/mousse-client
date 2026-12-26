// A bot's draft (`bot:<botId>`) names no computer, so the computer whose chat wrote it is saved beside it: a handover
// after a restart finds it there once nothing else names the bot (phoneHandedOver.test.tsx, repairedComputer.test.tsx).
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import type { BotChatMessage, ComputerBots, ListBot } from '../../src/connection/bots'
import { fakeFollow } from '../../src/ui/dev/fakeFollow'
import { BotChat } from '../../src/ui/bots/BotChat'
import { ensureDraftOrigin, handOverComposers, holdUnsent, loadDraft, resetHandovers, saveDraft, saveDraftSkill } from '../../src/ui/lib/composerPrefs'
import { COMPOSER_QUOTE_EVENT, saveDraftQuotes } from '../../src/ui/lib/composerQuotes'
import { DRAFT_FILE_MAX_BYTES, forgetDraftOrigin, saveDraftAttachments } from '../../src/ui/lib/draftAttachments'
import { fakeIndexedDb } from './fakeIndexedDb'

const bot: ListBot = { id: 'bot-1', name: 'Pip', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }
const origin = () => localStorage.getItem('mousse.composer.origin.bot:bot-1')
/** The draft store's pictures and files. The app opens it once, so every test here shares it. */
const store = fakeIndexedDb()
const picture = { id: 'img-1', name: 'photo.jpg', mimeType: 'image/jpeg', data: 'AAAA', preview: '' }

/** Bots whose sends wait until the test answers them, as a computer does that has not answered yet. */
function setup() {
  const none = vi.fn(async () => { throw new Error('unused') })
  const answers: Array<{ resolve: (sent: BotChatMessage) => void; reject: (error: Error) => void; text: string }> = []
  const bots = {
    ...fakeFollow, chat: vi.fn(async () => ({ messages: [] })), stop: none, stopWork: none, markRead: vi.fn(async () => undefined), answer: none,
    // `/status` waits for the bot's details as long as a send waits for its answer.
    get: () => new Promise((resolve, reject) => { answers.push({ resolve: () => resolve(bot), reject, text: '' }) }),
    pause: none, resume: none, create: none, cancelReminder: none, memory: none, forgetMemory: none, attachment: none, removeSchedule: none, setSchedulePaused: none, restoreReminder: none, revokePermission: none,
    fileLimit: vi.fn(async () => 2 * 1024 * 1024 * 1024),
    send: (_botId: string, text: string) => new Promise<BotChatMessage>((resolve, reject) => { answers.push({ resolve, reject, text }) }),
  } as unknown as ComputerBots
  /** The chat opens (again): its box with what was kept for its draft. */
  const mount = () => render(<BotChat bot={bot} bots={bots} nodeId="node-studio" live={false} />)
  const first = mount()
  return {
    mount,
    unmount: first.unmount,
    answer: () => act(async () => { const { resolve, text } = answers.shift()!; resolve({ seq: 9, id: 'sent-1', at: '2026-11-12T10:05:00.000Z', author: 'owner', kind: 'text', text, chips: [] }) }),
    refuse: () => act(async () => { answers.shift()!.reject(new Error('The computer stopped answering.')) }),
  }
}
/** What `localStorage` is made from here: jsdom's own prototype, which a spy on the global `Storage` misses. */
const storagePrototype = () => Object.getPrototypeOf(localStorage) as Storage
const box = () => screen.findByPlaceholderText('Message Pip')
const write = async (text: string) => fireEvent.change(await box(), { target: { value: text } })
const send = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })) })

beforeEach(() => {
  localStorage.clear()
  store.rows.clear()
  vi.stubGlobal('indexedDB', store.factory)
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:thumb'), revokeObjectURL: vi.fn() })
  installMatchMedia()
})
// Nothing notes the bot as the computer's: only the origin saved with its draft can name it, as after a restart.
afterEach(() => {
  resetHandovers()
  store.releaseReads()
  store.releaseWrites()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('saves the computer with the draft as words are written, and forgets it as the box is emptied', async () => {
  setup()
  await write('Book the table')
  expect(origin()).toBe('["node-studio"]')
  await write('')
  // Once the attachments are read back too: none are kept.
  await waitFor(() => expect(origin()).toBeNull())
  expect(loadDraft('bot:bot-1')).toBe('')
})

it('keeps it while the draft holds a quote without words, and drops the quote with the draft when the phone changed hands', async () => {
  setup()
  await write('Book the table')
  const field = await box()
  act(() => { window.dispatchEvent(new CustomEvent(COMPOSER_QUOTE_EVENT, { detail: { target: field, quote: { text: 'what the owner quoted' } } })) })
  await screen.findByRole('list', { name: 'Replying to' })
  await write('')
  expect(origin()).toBe('["node-studio"]')
  act(() => { handOverComposers('node-studio', []) })
  await waitFor(() => expect(screen.queryByRole('list', { name: 'Replying to' })).toBeNull())
  expect(localStorage.getItem('mousse.composer.quotes.bot:bot-1')).toBeNull()
  expect(origin()).toBeNull()
})

it('keeps it for a draft of pictures alone while they are read back, also when the box closes before they are', async () => {
  await saveDraftAttachments('bot:bot-1', { images: [picture], files: [] })
  ensureDraftOrigin('bot:bot-1', 'node-studio')
  store.holdReads()
  const { unmount } = setup()
  await box()
  unmount()
  expect(origin()).toBe('["node-studio"]')
  store.releaseReads()
  // Opened again and read back: the picture is still the draft's.
  render(<BotChat bot={bot} bots={{ ...fakeFollow, chat: vi.fn(async () => ({ messages: [] })), markRead: vi.fn(async () => undefined) } as unknown as ComputerBots} nodeId="node-studio" live={false} />)
  await screen.findByRole('button', { name: /Remove/ })
  expect(origin()).toBe('["node-studio"]')
})

it('saves it after each kind of content is saved for the draft, and forgets it only once none is kept', async () => {
  const saves: Array<[string, () => unknown, () => unknown]> = [
    ['words', () => saveDraft('bot:bot-1', 'Words', 'node-studio'), () => saveDraft('bot:bot-1', '')],
    ['words on their way', () => holdUnsent('bot:bot-1', 'k', 'Held', 'node-studio'), () => localStorage.removeItem('mousse.composer.unsent.bot:bot-1')],
    ['quotes', () => saveDraftQuotes('bot:bot-1', [{ text: 'Quoted' }], 'node-studio'), () => saveDraftQuotes('bot:bot-1', [])],
    ['a skill', () => saveDraftSkill('bot:bot-1', { id: 's', name: 'skill' } as never, 'node-studio'), () => saveDraftSkill('bot:bot-1', undefined)],
    ['a picture', () => saveDraftAttachments('bot:bot-1', { images: [picture], files: [] }, 'node-studio'), () => saveDraftAttachments('bot:bot-1', { images: [], files: [] })],
  ]
  for (const [kind, save, clear] of saves) {
    await save()
    expect([kind, origin()]).toEqual([kind, '["node-studio"]'])
    await forgetDraftOrigin('bot:bot-1')
    expect([kind, origin()]).toEqual([kind, '["node-studio"]'])
    await clear()
    await forgetDraftOrigin('bot:bot-1')
    expect([kind, origin()]).toEqual([kind, null])
  }
})

it('saves the computer before each kind of content, and no content when the computer cannot be saved', async () => {
  saveDraft('bot:legacy', 'A draft from before')
  const order: string[] = []
  const setItem = storagePrototype().setItem
  let full = false
  vi.spyOn(storagePrototype(), 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    order.push(key)
    if (full && key.startsWith('mousse.composer.origin.')) throw new DOMException('Storage is full', 'QuotaExceededError')
    setItem.call(this, key, value)
  })
  const saves: Array<[string, string, () => unknown]> = [
    ['words', 'draft', () => saveDraft('bot:bot-1', 'Words', 'node-studio')],
    ['words on their way', 'unsent', () => holdUnsent('bot:bot-1', 'k', 'Held', 'node-studio')],
    ['quotes', 'quotes', () => saveDraftQuotes('bot:bot-1', [{ text: 'Quoted' }], 'node-studio')],
    ['a skill', 'skill', () => saveDraftSkill('bot:bot-1', { id: 's', name: 'skill' } as never, 'node-studio')],
  ]
  for (const [kind, name, save] of saves) {
    localStorage.removeItem('mousse.composer.origin.bot:bot-1')
    order.splice(0)
    save()
    expect([kind, order]).toEqual([kind, ['mousse.composer.origin.bot:bot-1', `mousse.composer.${name}.bot:bot-1`]])
  }
  full = true
  for (const [kind, name, save] of saves) {
    localStorage.removeItem('mousse.composer.origin.bot:bot-1')
    localStorage.removeItem(`mousse.composer.${name}.bot:bot-1`)
    save()
    expect([kind, localStorage.getItem(`mousse.composer.${name}.bot:bot-1`)]).toEqual([kind, null])
  }
  expect(loadDraft('bot:legacy')).toBe('A draft from before')
})

it('forgets it once the last picture kept is taken out of the box', async () => {
  await saveDraftAttachments('bot:bot-1', { images: [picture], files: [] }, 'node-studio')
  setup()
  const remove = await screen.findByRole('button', { name: /Remove/ })
  // Its forgetting is still on its way when the box finds itself empty.
  store.holdWrites()
  fireEvent.click(remove)
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  await act(async () => { store.releaseWrites(); await new Promise((resolve) => setTimeout(resolve, 20)) })
  expect(store.rows.has('bot:bot-1')).toBe(false)
  await waitFor(() => expect(origin()).toBeNull())
})

it('saves no computer for a file too large to keep with the draft, and saves it for one that is kept', async () => {
  setup()
  const sized = (name: string, size: number) => Object.defineProperty(new File([new Uint8Array(8)], name, { type: 'application/pdf' }), 'size', { value: size })
  await box()
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [sized('huge.pdf', DRAFT_FILE_MAX_BYTES + 1)] } })
  await screen.findByRole('button', { name: 'Remove huge.pdf' })
  expect(origin()).toBeNull()
  // Words written beside it, then taken out: the file alone keeps nothing.
  await write('Read this')
  expect(origin()).toBe('["node-studio"]')
  await write('')
  await waitFor(() => expect(origin()).toBeNull())
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [sized('plan.pdf', 1024)] } })
  await screen.findByRole('button', { name: 'Remove plan.pdf' })
  await waitFor(() => expect(origin()).toBe('["node-studio"]'))
})

it('forgets it when the computer takes a message whose box closed meanwhile, with nothing kept for the draft', async () => {
  const { answer, unmount } = setup()
  await write('/status')
  await send()
  unmount()
  expect(origin()).toBe('["node-studio"]')
  await answer()
  await waitFor(() => expect(origin()).toBeNull())
})

it('forgets it then too when the box opened again empty and stays on screen', async () => {
  const { answer, unmount, mount } = setup()
  await write('Book the table')
  await send()
  unmount()
  mount()
  await box()
  await answer()
  await waitFor(() => expect(origin()).toBeNull())
})

it('keeps it when the same person wrote again in a box opened and closed while the message was on its way', async () => {
  const { answer, unmount, mount } = setup()
  await write('Book the table')
  await send()
  unmount()
  const again = mount()
  await write('And a cake')
  again.unmount()
  await answer()
  expect(loadDraft('bot:bot-1')).toBe('And a cake')
  expect(origin()).toBe('["node-studio"]')
})

it('keeps it for a file picked in the box on screen while the message was on its way, before the file is saved', async () => {
  const { answer } = setup()
  await write('Book the table')
  await send()
  store.holdWrites()
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File([new Uint8Array(8)], 'plan.pdf', { type: 'application/pdf' })] } })
  await screen.findByRole('button', { name: 'Remove plan.pdf' })
  await answer()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  expect(origin()).toBe('["node-studio"]')
  store.releaseWrites()
})

it('forgets it when a command ends after its box closed, while a box opened again was still reading the draft back and closed too', async () => {
  const { answer, unmount, mount } = setup()
  await write('/status')
  await send()
  unmount()
  store.holdReads()
  const again = mount()
  await box()
  await answer()
  again.unmount()
  store.releaseReads()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  expect(loadDraft('bot:bot-1')).toBe('')
  expect(store.rows.has('bot:bot-1')).toBe(false)
  expect(origin()).toBeNull()
})

it('keeps it for words written in one of two boxes of the draft while its message was on its way, the other box empty', async () => {
  const { answer, mount } = setup()
  mount()
  const [first] = await screen.findAllByPlaceholderText('Message Pip')
  fireEvent.change(first!, { target: { value: 'Book the table' } })
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send' })[0]!) })
  fireEvent.change(first!, { target: { value: 'And a cake' } })
  await answer()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  expect(loadDraft('bot:bot-1')).toBe('And a cake')
  expect(origin()).toBe('["node-studio"]')
})

it('keeps it for words written while an empty box was still reading the draft back to see whether it keeps anything', async () => {
  ensureDraftOrigin('bot:bot-1', 'node-studio')
  store.holdReads()
  setup()
  await write('Book the table')
  store.releaseReads()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  expect(origin()).toBe('["node-studio"]')
})

it('saves it again for a file whose save lands after another box found nothing kept', async () => {
  const { answer, unmount, mount } = setup()
  await write('Book the table')
  await send()
  unmount()
  mount()
  await box()
  store.holdWrites()
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File([new Uint8Array(8)], 'plan.pdf', { type: 'application/pdf' })] } })
  await screen.findByRole('button', { name: 'Remove plan.pdf' })
  // The closed box's send ends: nothing is kept yet, the file's save still waiting.
  await answer()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  await act(async () => { store.releaseWrites(); await new Promise((resolve) => setTimeout(resolve, 20)) })
  expect(store.rows.has('bot:bot-1')).toBe(true)
  expect(origin()).toBe('["node-studio"]')
})

it('keeps it when a picture alone was kept for the draft meanwhile', async () => {
  const { answer, unmount } = setup()
  await write('Book the table')
  await send()
  unmount()
  await saveDraftAttachments('bot:bot-1', { images: [picture], files: [] })
  await answer()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  expect(origin()).toBe('["node-studio"]')
})

it('keeps it while the message is on its way, and forgets it with the draft once the computer took it', async () => {
  const { answer } = setup()
  await write('Book the table')
  await send()
  // The box is empty, but the words are held on the phone until the send ends: they are still the computer's.
  expect(origin()).toBe('["node-studio"]')
  await answer()
  await waitFor(() => expect(origin()).toBeNull())
})

it('keeps it with the words that come back when the computer did not take them, for the same person', async () => {
  const { refuse } = setup()
  await write('Book the table')
  await send()
  await refuse()
  await waitFor(async () => expect(await box()).toHaveValue('Book the table'))
  expect(loadDraft('bot:bot-1')).toBe('Book the table')
  expect(origin()).toBe('["node-studio"]')
})

it('puts no words back of a send that ends after the phone changed hands, nor saves the computer for them; the next person’s words get it', async () => {
  const { refuse } = setup()
  await write('The owner’s note')
  await send()
  // The computer's lists no longer name the bot: only the origin saved with the draft does.
  act(() => { handOverComposers('node-studio', []) })
  expect(origin()).toBeNull()
  await refuse()
  expect(await box()).toHaveValue('')
  expect(loadDraft('bot:bot-1')).toBe('')
  expect(origin()).toBeNull()
  await write('The guest’s note')
  expect(loadDraft('bot:bot-1')).toBe('The guest’s note')
  expect(origin()).toBe('["node-studio"]')
})

it.each([['takes', 'answer'], ['refuses', 'refuse']] as const)('leaves the next person’s draft and its computer alone when the computer %s the last person’s message after they wrote', async (_, how) => {
  const sending = setup()
  await write('The owner’s note')
  await send()
  act(() => { handOverComposers('node-studio', []) })
  await write('The guest’s note')
  expect(origin()).toBe('["node-studio"]')
  const set = vi.spyOn(storagePrototype(), 'setItem')
  const removed = vi.spyOn(storagePrototype(), 'removeItem')
  await sending[how]()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  const touched = [...set.mock.calls, ...removed.mock.calls].map(([key]) => key).filter((key) => /\.(draft|origin)\.bot:bot-1$/.test(key))
  expect(touched).toEqual([])
  expect(await box()).toHaveValue('The guest’s note')
  expect(loadDraft('bot:bot-1')).toBe('The guest’s note')
  expect(origin()).toBe('["node-studio"]')
})

it('empties the box on screen of a bot its computer no longer lists when the phone changed hands, and saves none of it again', async () => {
  setup()
  await write('The owner’s note')
  act(() => { handOverComposers('node-studio', []) })
  await waitFor(async () => expect(await box()).toHaveValue(''))
  expect(loadDraft('bot:bot-1')).toBe('')
  expect(origin()).toBeNull()
})

it('keeps the box and its draft when another computer’s phone changed hands', async () => {
  setup()
  await write('The owner’s note')
  act(() => { handOverComposers('node-laptop', []) })
  expect(await box()).toHaveValue('The owner’s note')
  expect(loadDraft('bot:bot-1')).toBe('The owner’s note')
  expect(origin()).toBe('["node-studio"]')
})
