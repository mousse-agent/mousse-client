import { threadMention } from '../../src/ui/lib/composerText'
import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { dragConversation, installMatchMedia, renderApp } from './helpers'
import { FakeSession, type FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { takeBack } from '../../src/ui/state/router'
import { setSendModeWhileReplying } from '../../src/ui/lib/composerPrefs'
import { APPROVAL_SETTLE_MS } from '../../src/ui/timeline/ApprovalDock'
import { NetError } from '../../src/net/errors'
import { LinkDownError, SteerNotReadyError, type ChatItem, type PendingQuestions } from '../../src/connection/types'

/** Opens the model sheet from the title bar: the thread settings button, then the Thread sheet's Model row. */
function openModelSheet() {
  fireEvent.click(screen.getByRole('button', { name: /^Thread settings: / }))
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Thread' })).getByRole('button', { name: /^Model, / }))
}


// The bot chat is a lazy module (HomeScreen.tsx): loaded cold, it alone can take longer than a `findBy…` waits, or a
// test's time, on a busy machine. It is loaded here first, and the tests wait on what shows.
beforeAll(() => import('../../src/ui/bots/BotChat'))
beforeEach(() => installMatchMedia())
afterEach(() => {
  vi.useRealTimers()
  setSendModeWhileReplying('queue')
  localStorage.removeItem('mousse.composer.steerThreads.v1')
})

/**
 * An emoji button of the panel by its name. Exactly what `getByRole('button', { name })` finds, without computing the
 * accessible name of each of the panel's hundreds of buttons.
 */
function emojiButton(panel: HTMLElement, name: string): HTMLElement {
  const found = panel.querySelectorAll<HTMLElement>(`button[aria-label="${name}"]`)
  expect(found).toHaveLength(1)
  return found[0]
}

const SHOWCASE = 't-showcase'

const thread = (threadId: string) => [
  { name: 'home' as const },
  { name: 'thread' as const, nodeId: 'node-studio', threadId }
]

async function open(threadId = 't-voices', options: { tickMs?: number; steerReadMs?: number; steerWaitsFor?: string } = {}) {
  const { connection } = renderApp({ signedIn: true, routes: thread(threadId), ...options })
  await screen.findByLabelText('Message')
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading thread' })).not.toBeInTheDocument())
  // The computer's controls arrive after the thread opens.
  await screen.findByRole('button', { name: /^Thread settings: / })
  const session = () => (connection as FakeMousseConnection).lastSession!
  return { connection, session }
}

function type(text: string) {
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } })
}

describe('composer controls', () => {
  it('keeps the keyboard up: pressing Send, Queue or Steer leaves focus in the box', async () => {
    await open('t-voices', { tickMs: 200 })
    const box = screen.getByLabelText('Message')
    type('Long job')
    box.focus()
    // A press that took focus would close the soft keyboard: the button keeps it in the box.
    expect(fireEvent.pointerDown(screen.getByRole('button', { name: 'Send' }))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(box).toHaveValue(''))
    expect(document.activeElement).toBe(box)
    await screen.findByRole('button', { name: 'Stop' })
    type('Later')
    expect(fireEvent.pointerDown(screen.getByRole('button', { name: 'Queue message' }))).toBe(false)
    act(() => setSendModeWhileReplying('steer'))
    expect(fireEvent.pointerDown(await screen.findByRole('button', { name: 'Steer message' }))).toBe(false)
    expect(document.activeElement).toBe(box)
  })

  it('shows the model and its level on one button, and stores a picked model on the thread', async () => {
    const { session } = await open()
    // As the desktop's model button: the short name, then the reasoning level. No mode or effort pills.
    expect(screen.getByRole('button', { name: /^Thread settings: Opus 4\.8, High effort/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Mode: / })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Reasoning effort: / })).not.toBeInTheDocument()

    openModelSheet()
    const models = await screen.findByRole('menu', { name: 'Models' })
    // Grouped by provider like the desktop: a rail with All and each provider.
    expect(screen.getByRole('tab', { name: /OpenAI/ })).toBeInTheDocument()
    fireEvent.click(within(models).getByRole('menuitemradio', { name: 'GPT 5.5, OpenAI' }))

    // The level carries over when the new model has it.
    expect(await screen.findByRole('button', { name: /^Thread settings: GPT 5\.5, High effort/ })).toBeInTheDocument()
    await waitFor(async () => expect((await session().getThread('t-voices')).model).toEqual({ instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' }))

    // The picker's reasoning levels are the selected model's.
    openModelSheet()
    const levels = await screen.findByRole('radiogroup', { name: 'Reasoning for GPT 5.5' })
    fireEvent.click(within(levels).getByRole('radio', { name: 'Extra high' }))
    expect(await screen.findByRole('button', { name: /^Thread settings: GPT 5\.5, Extra high effort/ })).toBeInTheDocument()
    await waitFor(async () => expect((await session().getThread('t-voices')).model).toEqual({ instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'xhigh' }))
  })

  it('saves a model picked under the second account of a provider on that account, and marks it there alone', async () => {
    const { session } = await open()
    openModelSheet()
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Models' })).getByRole('menuitemradio', { name: 'Claude Opus 4.8, Claude Code 2' }))
    await waitFor(async () => expect((await session().getThread('t-voices')).model).toEqual({ instanceId: 'claude:work', model: 'claude-opus-4-8', effort: 'high' }))

    openModelSheet()
    const models = await screen.findByRole('menu', { name: 'Models' })
    await waitFor(() => expect(within(models).getByRole('menuitemradio', { name: 'Claude Opus 4.8, Claude Code 2' })).toBeEnabled())
    expect(within(models).getAllByRole('menuitemradio', { checked: true }).map((row) => row.getAttribute('aria-label'))).toEqual(['Claude Opus 4.8, Claude Code 2'])
    // Another reasoning level keeps the account.
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Reasoning for Opus 4.8' })).getByRole('radio', { name: 'Low' }))
    await waitFor(async () => expect((await session().getThread('t-voices')).model).toEqual({ instanceId: 'claude:work', model: 'claude-opus-4-8', effort: 'low' }))
  })

  it('keeps a pick on screen when a read that started during its save answers from before it', async () => {
    const { session } = await open()
    const save = session().setThreadModel.bind(session())
    let release: () => void = () => undefined
    vi.spyOn(session(), 'setThreadModel').mockImplementation((id, model) => new Promise((resolve, reject) => { release = () => save(id, model).then(resolve, reject) }))
    openModelSheet()
    const row = within(await screen.findByRole('menu', { name: 'Models' })).getByRole('menuitemradio', { name: 'Claude Opus 4.8, Claude Code 2' })
    await waitFor(() => expect(row).toBeEnabled())
    fireEvent.click(row)
    // The thread settings open again while the pick is still being saved: their read answers with the old model.
    fireEvent.click(screen.getByRole('button', { name: /^Thread settings: / }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Thread' })).getByRole('button', { name: /^Model, / }))
    const models = await screen.findByRole('menu', { name: 'Models' })
    await waitFor(() => expect(within(models).getByRole('menuitemradio', { name: 'Claude Opus 4.8, Claude Code 2' })).toBeEnabled())
    expect(within(models).getAllByRole('menuitemradio', { checked: true }).map((entry) => entry.getAttribute('aria-label'))).toEqual(['Claude Opus 4.8, Claude Code 2'])
    release()
    await waitFor(async () => expect((await session().getThread('t-voices')).model).toEqual({ instanceId: 'claude:work', model: 'claude-opus-4-8', effort: 'high' }))
    expect(within(screen.getByRole('menu', { name: 'Models' })).getAllByRole('menuitemradio', { checked: true }).map((entry) => entry.getAttribute('aria-label'))).toEqual(['Claude Opus 4.8, Claude Code 2'])
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(await screen.findByRole('button', { name: /^Thread settings: Opus 4\.8, High effort/ })).toBeInTheDocument()
  })

  it('puts back what the thread had and says why when the computer refuses a picked model', async () => {
    const { session } = await open()
    vi.spyOn(session(), 'setThreadModel').mockRejectedValue(new Error('That model is no longer offered.'))
    openModelSheet()
    const row = within(await screen.findByRole('menu', { name: 'Models' })).getByRole('menuitemradio', { name: 'GPT 5.5, OpenAI' })
    await waitFor(() => expect(row).toBeEnabled())
    fireEvent.click(row)
    expect(await screen.findByRole('button', { name: /^Thread settings: Opus 4\.8/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Thread settings: / }))
    expect(within(await screen.findByRole('dialog', { name: 'Thread' })).getByRole('alert')).toHaveTextContent('That model is no longer offered.')
  })

  it('reads the models and the thread again when the model sheet opens, and takes no pick until they are in', async () => {
    const { session } = await open()
    const options = vi.spyOn(session(), 'composerOptions')
    let release: () => void = () => undefined
    const read = session().getThread.bind(session())
    vi.spyOn(session(), 'getThread').mockImplementation((id) => new Promise((resolve) => { release = () => resolve(read(id)) }))
    openModelSheet()
    const row = within(await screen.findByRole('menu', { name: 'Models' })).getByRole('menuitemradio', { name: 'GPT 5.5, OpenAI' })
    expect(options).toHaveBeenCalled()
    expect(row).toBeDisabled()
    // A tap that gets through anyway is checked again when it is sent, and changes nothing.
    fireEvent.click(row)
    release()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByRole('button', { name: /^Thread settings: Opus 4\.8/ })).toBeInTheDocument()
    expect((await read('t-voices')).model).toBeUndefined()
    openModelSheet()
    release()
    await waitFor(() => expect(within(screen.getByRole('menu', { name: 'Models' })).getByRole('menuitemradio', { name: 'GPT 5.5, OpenAI' })).toBeEnabled())
  })

  it('keeps the newest sheet read when an older one ends later', async () => {
    const { session } = await open()
    const read = session().getThread.bind(session())
    const held: Array<() => void> = []
    vi.spyOn(session(), 'getThread').mockImplementation((id) => {
      // Read now, answered later: what the thread was when this read began.
      const answer = read(id)
      return new Promise((resolve) => held.push(() => resolve(answer)))
    })
    openModelSheet()
    await waitFor(() => expect(held).toHaveLength(1))
    fireEvent.keyDown(document, { key: 'Escape' })
    await session().setThreadModel('t-voices', { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' })
    openModelSheet()
    await waitFor(() => expect(held).toHaveLength(2))
    held[1]()
    expect(await screen.findByRole('button', { name: /^Thread settings: GPT 5\.5, High effort/ })).toBeInTheDocument()
    held[0]()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByRole('button', { name: /^Thread settings: GPT 5\.5, High effort/ })).toBeInTheDocument()
  })

  it('keeps the sheet waiting for its own read, even when an earlier read of the thread ends later', async () => {
    const original = FakeSession.prototype.getThread
    const held: Array<() => void> = []
    const spy = vi.spyOn(FakeSession.prototype, 'getThread').mockImplementation(function (this: FakeSession, id: string) {
      return new Promise((resolve) => held.push(() => resolve(original.call(this, id))))
    })
    try {
      renderApp({ signedIn: true, routes: thread('t-voices') })
      // The models are in before the thread: the sheet opens and starts its own read.
      await screen.findByRole('button', { name: /^Thread settings: / })
      openModelSheet()
      await waitFor(() => expect(held).toHaveLength(2))
      held[0]()
      await new Promise((resolve) => setTimeout(resolve, 20))
      const row = () => within(screen.getByRole('menu', { name: 'Models' })).getByRole('menuitemradio', { name: 'GPT 5.5, OpenAI' })
      expect(row()).toBeDisabled()
      held[1]()
      await waitFor(() => expect(row()).toBeEnabled())
    } finally {
      spy.mockRestore()
    }
  })

  it('keeps the thread read when the model list cannot be read again', async () => {
    const { session } = await open()
    // Another device picks a model; then the computer's model list fails to load.
    await session().setThreadModel('t-voices', { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' })
    vi.spyOn(session(), 'composerOptions').mockRejectedValue(new Error('offline'))
    openModelSheet()
    expect(await screen.findByRole('button', { name: /^Thread settings: GPT 5\.5, High effort/ })).toBeInTheDocument()
    await waitFor(() => expect(within(screen.getByRole('menu', { name: 'Models' })).getByRole('menuitemradio', { name: 'GPT 5.5, OpenAI' })).toBeEnabled())
  })

  it('offers Fast and long-context variants, shows the permission mode, and filters by search and favorites', async () => {
    await open()
    openModelSheet()
    // Under the list, as in the desktop picker's footer: the speed, then the thread's permission mode.
    expect(await screen.findByRole('note', { name: 'Permission mode: Auto-accept edits' })).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Speed' })).getByRole('radio', { name: 'Fast' }))
    expect(await screen.findByRole('button', { name: /^Thread settings: Opus 4\.8 Fast, High effort/ })).toBeInTheDocument()

    openModelSheet()
    fireEvent.click(await screen.findByRole('button', { name: '1M' }))
    expect(await screen.findByRole('button', { name: /^Thread settings: Sonnet 4\.6 · 1M/ })).toBeInTheDocument()

    openModelSheet()
    fireEvent.change(await screen.findByLabelText('Search models'), { target: { value: '5.5 mini' } })
    expect(within(screen.getByRole('menu', { name: 'Models' })).getAllByRole('menuitemradio').map((row) => row.getAttribute('aria-label'))).toEqual(['GPT 5.5 mini, OpenAI'])
    fireEvent.change(screen.getByLabelText('Search models'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add Claude Haiku 4.5 to favorites' }))
    fireEvent.click(screen.getByRole('button', { name: 'Favorites only' }))
    expect(within(screen.getByRole('menu', { name: 'Models' })).getAllByRole('menuitemradio').map((row) => row.getAttribute('aria-label'))).toEqual(['Claude Haiku 4.5, Anthropic'])
  })

  it('sends an image with no chat mode, as the desktop does', async () => {
    const { session } = await open()
    const png = new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], 'shot.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [png] } })
    expect(await screen.findByRole('button', { name: 'Remove shot.png' })).toBeInTheDocument()
    // A picture shows as a large thumbnail with no name: the name is only its alt text.
    const tile = document.querySelector('.m-tile--picture')!
    expect(tile.querySelector('img')).toHaveAttribute('alt', 'shot.png')
    expect(tile).not.toHaveTextContent('shot.png')
    // Many attachments stay in one row that scrolls sideways, so they never push the text box off a short screen.
    const css = readFileSync('src/ui/theme/app.css', 'utf8')
    expect(css).toMatch(/\.m-composer__attachments\[data-tiles\] \{[^}]*flex-wrap: nowrap;[^}]*overflow-x: auto;/)
    // A picture alone leaves the box empty: the microphone stays beside Send, which can send it.
    expect(screen.getByRole('button', { name: 'Voice input' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
    type('What is wrong here?')
    // Words too: the microphone stays beside Send, to dictate more.
    expect(screen.getByRole('button', { name: 'Voice input' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent).toHaveLength(1))
    expect(session().sent[0]).toMatchObject({
      kind: 'send',
      text: 'What is wrong here?',
      options: { images: [{ name: 'shot.png', mimeType: 'image/png', data: 'iVBORwECAw==' }] }
    })
    expect(session().sent[0].options).not.toHaveProperty('mode')
    expect(screen.queryByRole('button', { name: 'Remove shot.png' })).not.toBeInTheDocument()
  })

  it('attaches from a Camera, Photos or Files sheet, and the camera takes a picture at once', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }))
    const sheet = await screen.findByRole('dialog', { name: 'Attach' })
    // A thread takes pictures, videos and any file, within the limits under the list.
    expect(within(sheet).getAllByRole('button').map((row) => row.textContent)).toEqual(expect.arrayContaining([
      'CameraTake a photo or a video',
      'PhotosPictures and videos from your library',
      'FilesAny file: documents, archives, code',
    ]))
    expect(within(sheet).getByText('Up to 10 files and 18 MB per message.')).toBeInTheDocument()
    const camera = screen.getByTestId('composer-camera-input') as HTMLInputElement
    expect(camera.getAttribute('capture')).toBe('environment')
    expect(camera.accept).toBe('image/*,video/*')
    expect((screen.getByTestId('composer-photo-input') as HTMLInputElement).accept).toBe('image/*,video/*')
    expect((screen.getByTestId('composer-file-input') as HTMLInputElement).accept).toBe('')
    let opened = false
    camera.addEventListener('click', () => { opened = true })
    fireEvent.click(within(sheet).getByRole('button', { name: /Camera/ }))
    expect(opened).toBe(true)
    expect(screen.queryByRole('dialog', { name: 'Attach' })).not.toBeInTheDocument()
    const jpg = new File([new Uint8Array([255, 216, 255, 1])], 'photo.jpg', { type: 'image/jpeg' })
    fireEvent.change(camera, { target: { files: [jpg] } })
    expect(await screen.findByRole('button', { name: 'Remove photo.jpg' })).toBeInTheDocument()
  })

  it('lists slash commands and picks a skill for one message', async () => {
    const { session } = await open()
    type('/')
    const list = await screen.findByRole('listbox', { name: 'Commands' })
    const names = within(list).getAllByRole('option').map((option) => option.textContent ?? '')
    expect(names.some((name) => name.startsWith('/new'))).toBe(true)
    // Usage opens the phone's own screen: listed once, though the computer lists it too.
    expect(names.filter((name) => name.startsWith('/usage'))).toHaveLength(1)
    type('/sk')
    fireEvent.click(within(screen.getByRole('listbox', { name: 'Commands' })).getByRole('option', { name: /\/skills/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Code review/ }))
    expect(await screen.findByRole('button', { name: 'Remove skill Code review' })).toBeInTheDocument()
    type('Check the diff')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent).toHaveLength(1))
    expect(session().sent[0].options).toMatchObject({ mode: { type: 'skill', skillId: 'skill-review' } })
  })

  it('queues a message while a turn runs and runs it after, with no send mode button and the microphone there while the box is empty', async () => {
    // The phone once kept Steer per thread: such a choice is no longer read.
    localStorage.setItem('mousse.composer.steerThreads.v1', JSON.stringify(['node-studio.t-voices']))
    // A clock that runs on its own but can be pushed on, so the reply streams out at once instead of tick by tick.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const { session } = await open('t-voices', { tickMs: 40 })
    type('First')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    const form = screen.getByLabelText('Message').closest('form')!
    // Queue by default: the setting lives in Settings, not on the composer.
    expect(screen.getByLabelText('Message')).toHaveAttribute('placeholder', 'Queue a message')
    expect(within(form).queryByRole('button', { name: /^Send mode/ })).not.toBeInTheDocument()
    expect(within(form).getByRole('button', { name: 'Voice input' })).toBeEnabled()
    type('Second')
    // Words in the box: the microphone stays beside them, as on the desktop.
    expect(within(form).getByRole('button', { name: 'Voice input' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    const queue = await screen.findByRole('region', { name: 'Queued messages' })
    expect(within(queue).getByText('Second')).toBeInTheDocument()
    // The first reply streams out (a tick per word) and the queued message runs after it.
    for (let step = 0; step < 100 && session().sent.length < 3; step++) await act(() => vi.advanceTimersByTimeAsync(40))
    await waitFor(() => expect(session().sent.map((entry) => [entry.kind, entry.text])).toEqual([['send', 'First'], ['queue', 'Second'], ['send', 'Second']]), { timeout: 8000 })
    // Typed messages are never marked spoken: only voice chat's are.
    expect(session().sent.filter((entry) => entry.options && 'spoken' in entry.options)).toEqual([])
  })

  it('shows queued messages at the end of the conversation, edits one in place and moves it', async () => {
    const { session } = await open(SHOWCASE)
    const queue = await screen.findByRole('region', { name: 'Queued messages' })
    // The full text of each, with one Queued label for the group.
    expect(within(queue).getByText(/first retry after 1 s/)).toBeInTheDocument()
    expect(within(queue).getAllByRole('img', { name: 'Queued' })).toHaveLength(1)

    fireEvent.click(within(queue).getAllByRole('button', { name: 'Edit queued message' })[0])
    const editor = within(queue).getByRole('textbox', { name: 'Edit queued message' })
    fireEvent.change(editor, { target: { value: 'Move the pill first.' } })
    fireEvent.click(within(queue).getByRole('button', { name: 'Save' }))
    // (A controlled textarea's text is its value too: look for the bubble.)
    expect(await within(queue).findByText('Move the pill first.', { selector: '.m-queued__message .m-md-p' })).toBeInTheDocument()
    // Saved in place: same message, same place, nothing sent.
    const listed = await session().listQueue(SHOWCASE)
    expect(listed.map((item) => [item.id, item.content])).toEqual([['q-show-1', 'Move the pill first.'], ['q-show-2', expect.stringMatching(/^And add a test/)]])
    expect(session().sent).toEqual([])

    fireEvent.click(within(queue).getAllByRole('button', { name: 'Move down' })[0])
    await waitFor(async () => expect((await session().listQueue(SHOWCASE)).map((item) => item.id)).toEqual(['q-show-2', 'q-show-1']))

    fireEvent.click(within(queue).getAllByRole('button', { name: 'Remove queued message' })[0])
    await waitFor(async () => expect((await session().listQueue(SHOWCASE)).map((item) => item.id)).toEqual(['q-show-1']))
    expect(within(queue).queryByText(/first retry/)).not.toBeInTheDocument()
  })

  it('keeps an edit whose message changed elsewhere until the draft is kept or dropped', async () => {
    const { session } = await open(SHOWCASE)
    const queue = await screen.findByRole('region', { name: 'Queued messages' })
    fireEvent.click(within(queue).getAllByRole('button', { name: 'Edit queued message' })[0])
    fireEvent.change(within(queue).getByRole('textbox', { name: 'Edit queued message' }), { target: { value: 'Mine' } })
    await session().editQueued(SHOWCASE, 'q-show-1', 'Theirs')
    fireEvent.click(within(queue).getByRole('button', { name: 'Save' }))
    expect(await within(queue).findByRole('alert')).toHaveTextContent('Changed elsewhere')
    expect(within(queue).getByRole('button', { name: 'Save' })).toBeDisabled()
    fireEvent.click(within(queue).getByRole('button', { name: 'Keep mine' }))
    fireEvent.click(within(queue).getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await session().listQueue(SHOWCASE))[0].content).toBe('Mine'))
  })

  it('steers once Settings says Steer, follows a change at once, and Send now steers a queued message', async () => {
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    type('Later')
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    const queue = await screen.findByRole('region', { name: 'Queued messages' })
    await within(queue).findByRole('button', { name: 'Send now' })

    // Changing the setting never sends; the open composer follows it, and the send button then steers.
    act(() => setSendModeWhileReplying('steer'))
    expect(screen.getByLabelText('Message')).toHaveAttribute('placeholder', 'Steer the reply')
    expect(session().sent.map((entry) => entry.kind)).toEqual(['send', 'queue'])
    type('Use the cached icons')
    fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
    await waitFor(() => expect(session().sent.map((entry) => [entry.kind, entry.text])).toContainEqual(['steer', 'Use the cached icons']))
    // A typed steer is never marked spoken.
    expect(session().sent.find((entry) => entry.kind === 'steer')).not.toHaveProperty('options.spoken')

    fireEvent.click(within(queue).getByRole('button', { name: 'Send now' }))
    // It leaves the list at the tap.
    expect(within(queue).queryByText('Later')).not.toBeInTheDocument()
    await waitFor(() => expect(session().sent.map((entry) => [entry.kind, entry.text])).toContainEqual(['steer', 'Later']))
  })

  it('puts a steer straight at the end of the running reply, marked Steering until its copy lands, never in the queue', async () => {
    setSendModeWhileReplying('steer')
    const { session } = await open('t-voices', { tickMs: 200, steerReadMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    type('Later')
    fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
    // Everything the person sends from here, wherever it shows: never in the queue, never twice in the thread.
    const timeline = document.querySelector<HTMLElement>('.m-transcript')!
    const seenInQueue: string[] = []
    const seenTwice: string[] = []
    const watch = () => {
      for (const words of ['Use the cached icons', 'Later']) {
        if ([...document.querySelectorAll('.m-queued')].some((queue) => queue.textContent?.includes(words))) seenInQueue.push(words)
        if (within(timeline).queryAllByText(words).length > 1) seenTwice.push(words)
      }
    }
    const observer = new MutationObserver(watch)
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    try {
      await waitFor(() => expect(within(timeline).getByText('Later').closest('[data-steering]')).toBeNull())
      const listed = vi.spyOn(session(), 'listQueue')
      type('Use the cached icons')
      fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
      // At the tap, before the computer answers: at the end of the reply, as a steer, quietly marked.
      const drawn = within(timeline).getByText('Use the cached icons').closest('.m-tl-user')!
      expect(drawn).toHaveAttribute('data-steering')
      expect(drawn.closest('.m-tl-answer')).not.toBeNull()
      expect(drawn.closest('.m-tl-steers')).toHaveTextContent('Steering…')
      // Apart from the steer the reply has taken already, until it takes this one too.
      expect(drawn.closest('.m-tl-steers')).not.toHaveTextContent('Later')
      // The queue, read again after the steer while the computer still lists it as moving into the reply, never shows it.
      await waitFor(() => expect(listed).toHaveBeenCalled())
      expect((await session().listQueue('t-voices')).map((item) => [item.content, item.state])).toContainEqual(['Use the cached icons', 'steering'])
      // The computer's copy takes its place: the time and actions show.
      await waitFor(() => expect(within(timeline).getByText('Use the cached icons').closest('[data-steering]')).toBeNull())
      // The two steers sent one after another are one block.
      expect(within(screen.getByRole('group', { name: 'Steered messages' })).getByText('Later')).toBeInTheDocument()
      expect(session().sent.map((entry) => [entry.kind, entry.text])).toContainEqual(['steer', 'Use the cached icons'])
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
      watch()
      expect(seenInQueue).toEqual([])
      expect(seenTwice).toEqual([])
      expect(screen.queryByRole('region', { name: 'Queued messages' })).not.toBeInTheDocument()
      expect(screen.queryByText('Steering…')).not.toBeInTheDocument()
    } finally {
      observer.disconnect()
    }
  })

  it('shows a queued message sent now in the reply at once, never back in the queue', async () => {
    const { session } = await open('t-voices', { tickMs: 200, steerReadMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    type('Later')
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    const queue = await screen.findByRole('region', { name: 'Queued messages' })
    fireEvent.click(await within(queue).findByRole('button', { name: 'Send now' }))
    // The running reply: the last turn's answer.
    const timeline = [...document.querySelectorAll<HTMLElement>('.m-tl-answer')].at(-1)!
    expect(within(timeline).getByText('Later').closest('.m-tl-user')).toHaveAttribute('data-steering')
    await waitFor(() => expect(within(timeline).getByText('Later').closest('[data-steering]')).toBeNull())
    expect(within(timeline).getAllByText('Later')).toHaveLength(1)
    expect(session().sent.map((entry) => [entry.kind, entry.text])).toContainEqual(['steer', 'Later'])
    expect(screen.queryByRole('region', { name: 'Queued messages' })).not.toBeInTheDocument()
  })

  it('stops an answer still being sent when a message is queued to the thread', async () => {
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    // The reply asks for an approval, and the computer stops answering just then.
    const fake = session() as unknown as { questions: Map<string, PendingQuestions[]>; emit(threadId: string): void }
    const answering = vi.spyOn(session(), 'answerQuestions').mockRejectedValue(new LinkDownError())
    act(() => {
      fake.questions.set('t-voices', [{ requestId: 'ask-1', questions: [{ id: 'approval', prompt: 'Run a command on the computer?', options: [{ id: 'approve', label: 'Approve' }] }] }])
      fake.emit('t-voices')
    })
    const approve = await screen.findByRole('button', { name: 'Approve' })
    await new Promise((resolve) => setTimeout(resolve, APPROVAL_SETTLE_MS + 20))
    fireEvent.click(approve)
    await screen.findByText('Sending…')
    await waitFor(() => expect(answering).toHaveBeenCalled())

    fireEvent.click(screen.getByRole('button', { name: 'Write a message instead' }))
    type('Never mind, skip the release')
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    await waitFor(() => expect(screen.queryByText('Sending…')).not.toBeInTheDocument())
    const tries = answering.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(answering.mock.calls.length).toBe(tries)
  })

  it('keeps a steer made before the reply started its turn queued, says so quietly, and moves it in once it runs', async () => {
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    act(() => setSendModeWhileReplying('steer'))
    // The computer queues the steer but cannot move it into the reply yet (its turn has not started), twice.
    const fake = session()
    const steering = vi.spyOn(fake, 'steer').mockImplementationOnce(async (threadId, text) => ({ itemId: (await fake.enqueue(threadId, text)) as string, notReady: true }))
    const promote = fake.steerQueued.bind(fake)
    const promoted = vi.spyOn(fake, 'steerQueued').mockRejectedValueOnce(new SteerNotReadyError()).mockImplementation(promote)

    type('When will it look decent')
    fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
    // Sent: the composer is empty, the message waits in the queue saying so, and no error shows.
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
    expect(steering).toHaveBeenCalledTimes(1)
    const queue = await screen.findByRole('region', { name: 'Queued messages' })
    expect(await within(queue).findByText('Will steer when the thread starts')).toBeInTheDocument()
    expect(within(queue).getByText('When will it look decent')).toBeInTheDocument()
    // Only there: it is not drawn at the end of the reply as well while it waits.
    expect(screen.getAllByText('When will it look decent')).toHaveLength(1)
    expect(document.querySelector('[data-steering]')).toBeNull()
    expect(screen.queryByText(/has not started its turn|ordinal/)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    // The reply is running now: the message goes into it, and leaves the queue.
    await waitFor(() => expect(promoted).toHaveBeenCalledTimes(2), { timeout: 5_000 })
    await waitFor(() => expect(within(queue).queryByText('When will it look decent')).not.toBeInTheDocument(), { timeout: 5_000 })
    expect(fake.sent.map((entry) => [entry.kind, entry.text])).toContainEqual(['steer', 'When will it look decent'])
  }, 15_000)

  it('keeps a queued message sent now before the reply started its turn, and moves it in quietly once it runs', async () => {
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    type('Later')
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    const queue = await screen.findByRole('region', { name: 'Queued messages' })
    const fake = session()
    const promote = fake.steerQueued.bind(fake)
    vi.spyOn(fake, 'steerQueued').mockRejectedValueOnce(new SteerNotReadyError()).mockImplementation(promote)
    fireEvent.click(await within(queue).findByRole('button', { name: 'Send now' }))
    // Back in the list (it left it at the tap), saying it goes once the reply runs.
    expect(await screen.findByText('Will steer when the thread starts')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Queued messages' })).getByText('Later')).toBeInTheDocument()
    expect(screen.getAllByText('Later')).toHaveLength(1)
    expect(document.querySelector('[data-steering]')).toBeNull()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await waitFor(() => expect(fake.sent.map((entry) => [entry.kind, entry.text])).toContainEqual(['steer', 'Later']), { timeout: 5_000 })
  }, 15_000)

  it('says nothing about a steer with files when the reply ended while it went up, and keeps it queued', async () => {
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    act(() => setSendModeWhileReplying('steer'))
    const fake = session()
    const promoted = vi.spyOn(fake, 'steerQueued').mockRejectedValue(Object.assign(new Error('That reply has ended.'), { code: 'run_not_active' }))
    fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['%PDF-1.4'], 'notes.pdf', { type: 'application/pdf' })] } })
    await screen.findByRole('group', { name: 'notes.pdf' })
    type('Use these notes')
    fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
    await waitFor(() => expect(promoted).toHaveBeenCalled(), { timeout: 5_000 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByText(/queued to go next/)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  }, 15_000)

  it('says what a steer waits for, and Send now ends the wait; a try that fails says so and leaves it waiting', async () => {
    const { session } = await open('t-voices', { tickMs: 200, steerReadMs: 60_000, steerWaitsFor: 'npm test' })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    act(() => setSendModeWhileReplying('steer'))
    type('Use the cache')
    fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
    const steer = () => screen.getByRole('group', { name: 'Steered message' })
    await waitFor(() => expect(steer()).toHaveTextContent('Waiting for Bash: npm test'))
    vi.spyOn(session(), 'sendSteersNow').mockRejectedValueOnce(new Error('The computer did not answer.'))
    fireEvent.click(within(steer()).getByRole('button', { name: 'Stop and send now' }))
    expect(await screen.findByText('The computer did not answer.')).toBeInTheDocument()
    await waitFor(() => expect(within(steer()).getByRole('button', { name: 'Stop and send now' })).toBeEnabled())
    fireEvent.click(within(steer()).getByRole('button', { name: 'Stop and send now' }))
    await waitFor(() => expect(steer()).not.toHaveTextContent('Waiting for'))
    expect(steer()).toHaveTextContent('Use the cache')
    expect(within(steer()).queryByRole('button', { name: /send/i })).not.toBeInTheDocument()
  })

  it('sends the other way with Ctrl+Enter or Cmd+Enter on a hardware keyboard, whichever way Settings says', async () => {
    installMatchMedia((query) => query.includes('pointer: fine'))
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    const box = screen.getByLabelText('Message')
    const sent = () => session().sent.map((entry) => [entry.kind, entry.text])

    // Queue, the default: Enter queues and Ctrl+Enter steers.
    type('Queued')
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(sent()).toContainEqual(['queue', 'Queued']))
    type('Steered')
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(sent()).toContainEqual(['steer', 'Steered']))

    // Steer: Enter steers and Cmd+Enter queues.
    act(() => setSendModeWhileReplying('steer'))
    type('Steered too')
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(sent()).toContainEqual(['steer', 'Steered too']))
    type('Queued too')
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
    await waitFor(() => expect(sent()).toContainEqual(['queue', 'Queued too']))
    expect(sent()).toHaveLength(5)
  })

  it('keeps the thread composer to one row and puts the model button in the title bar, without the context ring on a phone', async () => {
    await open()
    const form = screen.getByLabelText('Message').closest('form')!
    expect(form).toHaveClass('m-composer--inline')
    expect(form.querySelector('.m-composer__footer')).toBeNull()
    // The model button is the title bar's, as the phone app's thread settings.
    expect(screen.getByRole('button', { name: /^Thread settings: / }).closest('header')).not.toBeNull()
    expect(within(form).queryByRole('button', { name: /^Thread settings: / })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Context / })).not.toBeInTheDocument()
    // The field holds emoji, attach and the microphone; send (voice chat while empty) is beside it.
    for (const name of ['Emoji', 'Attach', 'Voice input', 'Voice chat']) expect(within(form).getByRole('button', { name })).toBeInTheDocument()
    type('Hello')
    expect(within(form).getByRole('button', { name: 'Send' })).toBeInTheDocument()

    // Scrolling up leaves it as it is: there is no footer to fold.
    const scroller = document.querySelector<HTMLElement>('.m-thread__scroll')!
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    scroller.scrollTop = 600
    fireEvent.scroll(scroller)
    expect(form).not.toHaveAttribute('data-folded')
  })

  it('brings a reader who scrolled up to the end when they send, and keeps them there', async () => {
    await open()
    const scroller = document.querySelector<HTMLElement>('.m-thread__scroll')!
    let height = 2000
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => height })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    scroller.scrollTop = 1500
    dragConversation(scroller, 900)
    expect(await screen.findByRole('button', { name: /latest/i })).toBeInTheDocument()
    type('Hello')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(scroller.scrollTop).toBe(2000)
    expect(document.querySelector('.m-to-latest')).toHaveAttribute('data-hidden')
    // The message and the reply that follow keep the reader at the end.
    height = 2600
    await waitFor(() => expect(screen.getAllByText('Hello').length).toBeGreaterThan(0))
    await waitFor(() => expect(scroller.scrollTop).toBe(2600))
  })

  it('keeps a reader at the end when the conversation grows with no new message, and leaves one who scrolled up', async () => {
    // jsdom has no ResizeObserver: this one records what is observed, and the test says when a size changed.
    const observers: Array<{ callback: () => void; targets: Element[] }> = []
    vi.stubGlobal('ResizeObserver', class {
      private readonly entry: { callback: () => void; targets: Element[] }
      constructor(callback: () => void) {
        this.entry = { callback, targets: [] }
        observers.push(this.entry)
      }
      observe(target: Element) { this.entry.targets.push(target) }
      unobserve() {}
      disconnect() { this.entry.targets = [] }
    })
    try {
      await open()
      const scroller = document.querySelector<HTMLElement>('.m-thread__scroll')!
      const transcript = scroller.querySelector('.m-transcript')!
      let height = 2000
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => height })
      Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
      scroller.scrollTop = 1500
      fireEvent.scroll(scroller)
      // A picture loads in a message already shown: only the conversation grows, and nothing in the thread changed.
      const grow = (to: number) => {
        height = to
        for (const observer of observers) if (observer.targets.includes(transcript)) observer.callback()
      }
      expect(observers.some((observer) => observer.targets.includes(transcript))).toBe(true)
      grow(2400)
      expect(scroller.scrollTop).toBe(2400)
      // A reader who scrolled up stays where they are.
      dragConversation(scroller, 1400)
      grow(2800)
      expect(scroller.scrollTop).toBe(1000)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('brings a reader who scrolled up to the end when they steer a running turn', async () => {
    setSendModeWhileReplying('steer')
    await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    const scroller = document.querySelector<HTMLElement>('.m-thread__scroll')!
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 3000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    scroller.scrollTop = 400
    fireEvent.scroll(scroller)
    type('Use the cached icons')
    fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
    expect(scroller.scrollTop).toBe(3000)
  })

  it('shows the context ring beside the model button on a wide screen', async () => {
    installMatchMedia((query) => query.includes('min-width: 768px'))
    await open()
    const ring = await screen.findByRole('button', { name: /^Context \d+% used$/ })
    expect(ring.closest('header')).not.toBeNull()
    fireEvent.click(ring)
    expect(await screen.findByRole('dialog', { name: 'Context' })).toBeInTheDocument()
  })

  it('shows the thread\'s state in the title bar as one glyph: Waiting for your secret, then a spinner while a reply runs', async () => {
    await open('t-voices', { tickMs: 200 })
    const bar = screen.getByRole('banner')
    // This thread has a secret request open in the computer's lists.
    await waitFor(() => expect(bar.querySelector('.m-topbar__state--waiting')).not.toBeNull())
    expect(within(bar).getByText('Waiting for your secret')).toHaveClass('m-sr-only')
    cleanup()
    await open('t-landing', { tickMs: 200 })
    const idle = screen.getByRole('banner')
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(idle.querySelector('.m-topbar__state--working')).not.toBeNull())
    // No visible word: the spinner says it; the live line says it to screen readers.
    expect(within(idle).getByText('Working')).toHaveClass('m-sr-only')
    expect(idle.querySelector('.m-topbar__title p')?.textContent).not.toMatch(/Working/)
  })

  it('opens the Thread sheet from the title bar, and changes the effort (through the model picker) and access there', async () => {
    const { session } = await open()
    fireEvent.click(screen.getByRole('button', { name: /^Thread settings: / }))
    const sheet = await screen.findByRole('dialog', { name: 'Thread' })
    // Model and Access, each with its value; the effort is the model picker's Reasoning row, not a row of its own.
    expect(within(sheet).getAllByRole('button', { name: /^(Model|Effort|Access), / }).map((row) => row.getAttribute('aria-label')))
      .toEqual(['Model, Opus 4.8', 'Access, Auto-accept edits'])

    fireEvent.click(within(sheet).getByRole('button', { name: 'Model, Opus 4.8' }))
    const reasoning = await screen.findByRole('radiogroup', { name: /^Reasoning/ })
    await waitFor(() => expect(within(reasoning).getByRole('radio', { name: 'Medium' })).toBeEnabled())
    fireEvent.click(within(reasoning).getByRole('radio', { name: 'Medium' }))
    expect(await screen.findByRole('button', { name: /^Thread settings: Opus 4\.8, Medium effort/ })).toBeInTheDocument()
    await waitFor(async () => expect((await session().getThread('t-voices')).model).toEqual({ instanceId: 'pi:anthropic', model: 'claude-opus-4-8', effort: 'medium' }))

    // The mode stays: another one is a fork, made and opened with one tap.
    fireEvent.click(screen.getByRole('button', { name: /^Thread settings: / }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Thread' })).getByRole('button', { name: /^Access, / }))
    const access = within(await screen.findByRole('dialog', { name: 'Fork in another mode' }))
    expect(access.getAllByRole('menuitemradio').map((mode) => mode.querySelector('.m-option__title')?.textContent)).toEqual(['Ask before acting', 'Auto', 'Full access'])
    const full = access.getByRole('menuitemradio', { name: /Full access/ })
    await waitFor(() => expect(full).toBeEnabled())
    const fork = vi.spyOn(session(), 'forkThread').mockRejectedValueOnce(new NetError('no_forkable_run', 'Nothing here to fork yet.'))
    fireEvent.click(full)
    expect(await access.findByRole('alert')).toHaveTextContent('Nothing here to fork yet.')
    fireEvent.click(full)
    // Full access shows on the fork's button: its label, and the shield at the mark's corner.
    expect(await screen.findByRole('button', { name: /, Medium effort, Full access$/ })).toBeInTheDocument()
    expect(document.querySelector('.m-thread-model__access')).not.toBeNull()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // The second tap asked for the same fork.
    expect(fork.mock.calls[1]).toEqual(fork.mock.calls[0])
    expect((await session().getThread('t-voices')).permissionMode).toBe('accept_edits')
  })

  it('offers a fork onto a model that lacks the thread\'s access, in the nearest stricter mode', async () => {
    const { session } = await open()
    openModelSheet()
    const models = await screen.findByRole('menu', { name: 'Models' })
    const gemini = within(models).getByRole('menuitemradio', { name: /^Gemini .*Antigravity/ })
    await waitFor(() => expect(gemini).toBeEnabled())
    fireEvent.click(gemini)
    const fork = vi.spyOn(session(), 'forkThread').mockRejectedValueOnce(new NetError('no_forkable_run', 'Nothing here to fork yet.'))
    const button = await screen.findByRole('button', { name: 'Fork in Ask before acting' })
    const notice = button.closest<HTMLElement>('.m-box-row')!
    expect(within(notice).getByRole('alert')).toHaveTextContent(/^Antigravity has no Auto-accept edits\.$/)
    fireEvent.click(button)
    await waitFor(() => expect(notice).toHaveTextContent('Nothing here to fork yet.'))
    fireEvent.click(screen.getByRole('button', { name: 'Fork in Ask before acting' }))
    expect(await screen.findByRole('button', { name: /^Thread settings: Gemini .*Ask before acting$/ })).toBeInTheDocument()
    expect(fork.mock.calls[1]).toEqual(fork.mock.calls[0])
    // The thread itself keeps its model and its access.
    expect(await session().getThread('t-voices')).toMatchObject({ permissionMode: 'accept_edits' })
    expect((await session().getThread('t-voices')).model?.instanceId).not.toBe(fork.mock.calls[1]![1].model!.instanceId)
  })

  it('picks a fork\'s access until its first message, which carries it, and forks after that', async () => {
    const { session } = await open()
    const openAccess = async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Thread settings: / }))
      fireEvent.click(within(await screen.findByRole('dialog', { name: 'Thread' })).getByRole('button', { name: /^Access, / }))
    }
    const tap = async (dialog: string, mode: RegExp) => {
      const option = within(await screen.findByRole('dialog', { name: dialog })).getByRole('menuitemradio', { name: mode })
      await waitFor(() => expect(option).toBeEnabled())
      fireEvent.click(option)
    }
    const fork = vi.spyOn(session(), 'forkThread')
    await openAccess()
    await tap('Fork in another mode', /Full access/)
    await screen.findByRole('button', { name: /^Thread settings: .*Full access$/ })
    const id = await fork.mock.results[0]!.value as string

    // Another mode is picked in the fork itself; nothing goes to the computer yet.
    await openAccess()
    await tap('Access', /Ask before acting/)
    await screen.findByRole('button', { name: /^Thread settings: .*Ask before acting$/ })
    expect(fork).toHaveBeenCalledTimes(1)
    expect((await session().getThread(id)).permissionMode).toBe('full')

    type('Go on here')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent.at(-1)).toMatchObject({ threadId: id, text: 'Go on here', options: { permissionMode: 'ask' } }))
    expect(await session().getThread(id)).toMatchObject({ permissionMode: 'ask' })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument(), { timeout: 4000 })

    // Its first message went: the mode stays, and another one is a fork again.
    type('And this')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent.at(-1)).toMatchObject({ text: 'And this' }))
    expect(session().sent.at(-1)!.options).not.toHaveProperty('permissionMode')
    await openAccess()
    expect(await screen.findByRole('dialog', { name: 'Fork in another mode' })).toBeInTheDocument()
  })

  it('approves a plan in a fork in the mode shown there, though another was picked for the fork', async () => {
    const { session } = await open('t-showcase')
    const fork = vi.spyOn(session(), 'forkThread')
    const tap = async (dialog: string, mode: RegExp) => {
      fireEvent.click(screen.getByRole('button', { name: /^Thread settings: / }))
      fireEvent.click(within(await screen.findByRole('dialog', { name: 'Thread' })).getByRole('button', { name: /^Access, / }))
      const option = within(await screen.findByRole('dialog', { name: dialog })).getByRole('menuitemradio', { name: mode })
      await waitFor(() => expect(option).toBeEnabled())
      fireEvent.click(option)
    }
    await tap('Fork in another mode', /Full access/)
    await screen.findByRole('button', { name: /^Thread settings: .*Full access$/ })
    const id = await fork.mock.results[0]!.value as string
    await tap('Access', /Ask before acting/)
    await screen.findByRole('button', { name: /^Thread settings: .*Ask before acting$/ })

    fireEvent.click(await within(await screen.findByTestId('plan-card')).findByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(session().sent.at(-1)).toMatchObject({ threadId: id, options: { mode: 'build', permissionMode: 'ask' } }))
    expect(await session().getThread(id)).toMatchObject({ permissionMode: 'ask' })
  })

  it('sends the mode of a fork with a message written before the fork is read', async () => {
    const { session } = await open()
    const fork = vi.spyOn(session(), 'forkThread')
    const read = vi.spyOn(session(), 'getThread')
    fireEvent.click(screen.getByRole('button', { name: /^Thread settings: / }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Thread' })).getByRole('button', { name: /^Access, / }))
    const full = within(await screen.findByRole('dialog', { name: 'Fork in another mode' })).getByRole('menuitemradio', { name: /Full access/ })
    await waitFor(() => expect(full).toBeEnabled())
    read.mockImplementation(() => new Promise(() => {}))
    fireEvent.click(full)
    await screen.findByRole('button', { name: /^Thread settings: .*Full access$/ })
    type('Go on here')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent.at(-1)).toMatchObject({ text: 'Go on here', options: { permissionMode: 'full' } }))
    expect(session().sent.at(-1)!.threadId).toBe(await fork.mock.results[0]!.value)
  })

  it('keeps the skill, and shows the thread\'s last known model, when the thread opens again', async () => {
    const first = renderApp({ signedIn: true, routes: thread('t-voices') })
    await screen.findByRole('button', { name: /^Thread settings: / })
    openModelSheet()
    const models = await screen.findByRole('menu', { name: 'Models' })
    await waitFor(() => expect(within(models).getByRole('menuitemradio', { name: 'GPT 5.5, OpenAI' })).toBeEnabled())
    fireEvent.click(within(models).getByRole('menuitemradio', { name: 'GPT 5.5, OpenAI' }))
    expect(await screen.findByRole('button', { name: /^Thread settings: GPT 5\.5, High effort/ })).toBeInTheDocument()
    type('/sk')
    fireEvent.click(within(screen.getByRole('listbox', { name: 'Commands' })).getByRole('option', { name: /\/skills/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Code review/ }))
    await screen.findByRole('button', { name: 'Remove skill Code review' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    first.unmount()

    // Back again, with the computer out of reach for the thread's settings: the last model it gave shows, and the
    // skill is still picked.
    const read = vi.spyOn(FakeSession.prototype, 'getThread').mockRejectedValue(new Error('offline'))
    try {
      renderApp({ signedIn: true, routes: thread('t-voices') })
      expect(await screen.findByRole('button', { name: 'Remove skill Code review' })).toBeInTheDocument()
      expect(await screen.findByRole('button', { name: /^Thread settings: GPT 5\.5, High effort/ })).toBeInTheDocument()
    } finally {
      read.mockRestore()
    }
  })

  it('compacts with /compact and a focus instead of sending it, and gives the words back when the computer refuses', async () => {
    const compact = vi.fn(async (_threadId: string, _focus?: string): Promise<void> => undefined)
    const session = FakeSession.prototype as { compact?: typeof compact }
    session.compact = compact
    try {
      await open('t-voices')
      type('/comp')
      expect(await screen.findByText('Summarize the context now')).toBeInTheDocument()
      type('/compact the test names')
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      await waitFor(() => expect(compact).toHaveBeenCalledWith('t-voices', 'the test names'))
      expect(screen.getByLabelText('Message')).toHaveValue('')
      expect(screen.queryByText('/compact the test names')).not.toBeInTheDocument()
      compact.mockRejectedValueOnce(new Error('Wait for the turn to finish before compacting.'))
      type('/compact')
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      expect(await screen.findByText('Wait for the turn to finish before compacting.')).toBeInTheDocument()
      expect(screen.getByLabelText('Message')).toHaveValue('/compact')
    } finally {
      delete session.compact
    }
  })

  it('gives /compact back when it fails late before it ran, and leaves it to its row once it ran', async () => {
    let fail!: (cause: Error) => void
    const proto = FakeSession.prototype as { compact?: () => Promise<void> }
    proto.compact = () => new Promise<void>((_, reject) => { fail = reject })
    try {
      const { session } = await open('t-voices')
      const compact = async () => {
        type('/compact the test names')
        fireEvent.click(screen.getByRole('button', { name: 'Send' }))
        await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
      }
      await compact()
      await act(async () => fail(new NetError('peer_offline', 'The other computer stopped answering.')))
      expect(await screen.findByText('The other computer stopped answering.')).toBeInTheDocument()
      expect(screen.getByLabelText('Message')).toHaveValue('/compact the test names')
      await compact()
      const fake = session() as unknown as { itemsFor(id: string): ChatItem[]; emit(id: string): void }
      act(() => {
        fake.itemsFor('t-voices').push({ id: 'compacting', role: 'system', kind: 'compaction', text: 'Compacting context…', createdAt: Date.now(), status: 'streaming', compactionManual: true })
        fake.emit('t-voices')
      })
      expect(await screen.findByText(/Compacting context/)).toBeInTheDocument()
      await act(async () => fail(new NetError('peer_offline', 'The other computer stopped answering.')))
      expect(screen.queryByText('The other computer stopped answering.')).not.toBeInTheDocument()
      expect(screen.getByLabelText('Message')).toHaveValue('')
      act(() => {
        fake.itemsFor('t-voices').at(-1)!.status = 'done'
        fake.emit('t-voices')
      })
      // An earlier compaction, read with older messages meanwhile, is not this one's row.
      await compact()
      act(() => {
        fake.itemsFor('t-voices').unshift({ id: 'compacted-before', role: 'system', kind: 'compaction', text: 'Context compacted', createdAt: 1, status: 'done', compactionManual: true })
        fake.emit('t-voices')
      })
      await act(async () => fail(new NetError('thread_busy', 'Wait for the turn to finish before compacting.')))
      expect(screen.getByText('Wait for the turn to finish before compacting.')).toBeInTheDocument()
      expect(screen.getByLabelText('Message')).toHaveValue('/compact the test names')
    } finally {
      delete proto.compact
    }
  })

  it.each([
    ['puts a refused /compact in the thread’s draft', new NetError('thread_busy', 'Wait for the turn to finish before compacting.'), '/compact the test names'],
    ['puts nothing in the draft for one that may have run', new NetError('peer_offline'), null],
  ])('%s when the thread was left meanwhile', async (_, cause, draft) => {
    let fail!: (cause: Error) => void
    const proto = FakeSession.prototype as { compact?: () => Promise<void> }
    proto.compact = () => new Promise<void>((_resolve, reject) => { fail = reject })
    try {
      await open('t-voices')
      type('/compact the test names')
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
      cleanup()
      await act(async () => fail(cause))
      expect(localStorage.getItem('mousse.composer.draft.node-studio.t-voices')).toBe(draft)
    } finally {
      delete proto.compact
    }
  })

  it('stops a turn with /stop', async () => {
    await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    type('/stop')
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    expect(await screen.findByText('Stopped')).toBeInTheDocument()
  })
})

describe('composer emoji, mentions and recents', () => {
  it('picks emoji at the caret, remembers them as recent, and finds them by name', async () => {
    await open()
    type('Ship it')
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    box.setSelectionRange(4, 4)
    fireEvent.click(screen.getByRole('button', { name: 'Emoji' }))
    const panel = await screen.findByRole('region', { name: 'Emoji' })
    const rocket = emojiButton(panel, 'rocket')
    rocket.focus()
    fireEvent.click(rocket)
    // The panel keeps focus on the emoji, so the next pick is a tap or keypress away.
    expect(document.activeElement).toBe(rocket)
    fireEvent.click(emojiButton(panel, 'party popper'))
    expect(box.value).toBe('Ship🚀🎉 it')
    fireEvent.change(within(panel).getByLabelText('Search emoji'), { target: { value: 'thumbs up' } })
    expect(within(panel).getAllByRole('button', { name: /thumbs up/ })[0]).toHaveTextContent('👍')
    fireEvent.keyDown(within(panel).getByLabelText('Search emoji'), { key: 'Escape' })
    expect(screen.queryByRole('region', { name: 'Emoji' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Emoji' }))
    const recent = within(await screen.findByRole('region', { name: 'Emoji' })).getByRole('region', { name: 'Recent' })
    expect(within(recent).getAllByRole('button').map((button) => button.textContent)).toEqual(['🎉', '🚀'])
  })

  it('opens emoji in the keyboard’s place, under the composer, and gives the space back to the keyboard', async () => {
    await open()
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    box.focus()
    type('Hi')
    box.setSelectionRange(2, 2)
    fireEvent.click(screen.getByRole('button', { name: 'Emoji' }))
    // The keyboard goes down (the box lets go of focus) and the panel opens under the composer, not in a sheet.
    const panel = await screen.findByRole('region', { name: 'Emoji' })
    expect(screen.queryByRole('dialog', { name: 'Emoji' })).not.toBeInTheDocument()
    expect(document.activeElement).not.toBe(box)
    expect(box.closest('.m-composer-wrap')!.lastElementChild).toBe(panel)
    // The emoji button is now the keyboard button.
    const toggle = screen.getByRole('button', { name: 'Show keyboard' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveAttribute('aria-controls', panel.id)

    // It brings the keyboard back, the caret where it was; the panel holds the space until the keyboard is up.
    fireEvent.click(toggle)
    expect(document.activeElement).toBe(box)
    expect(box.selectionStart).toBe(2)
    expect(screen.getByRole('region', { name: 'Emoji' })).toBeInTheDocument()
    document.documentElement.dataset.keyboard = 'open'
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Emoji' })).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Emoji' })).toHaveAttribute('aria-expanded', 'false')
    document.documentElement.dataset.keyboard = 'closed'
  })

  it('closes the emoji panel on Back or a tap on the transcript, and goes anyway when no soft keyboard comes', async () => {
    // A clock that runs on its own but can be pushed past the wait for a soft keyboard.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Emoji' }))
    await screen.findByRole('region', { name: 'Emoji' })
    // Back closes the panel and stays on the thread.
    let taken = false
    act(() => { taken = takeBack() })
    expect(taken).toBe(true)
    expect(screen.queryByRole('region', { name: 'Emoji' })).not.toBeInTheDocument()
    expect(takeBack()).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Emoji' }))
    const panel = await screen.findByRole('region', { name: 'Emoji' })
    // A tap in the panel keeps it; one outside the composer closes it.
    fireEvent.pointerDown(emojiButton(panel, 'rocket'))
    expect(screen.getByRole('region', { name: 'Emoji' })).toBeInTheDocument()
    fireEvent.pointerDown(document.querySelector('.m-transcript')!)
    expect(screen.queryByRole('region', { name: 'Emoji' })).not.toBeInTheDocument()

    // A tap on the box with no soft keyboard (a hardware one): the panel goes after a moment.
    fireEvent.click(screen.getByRole('button', { name: 'Emoji' }))
    await screen.findByRole('region', { name: 'Emoji' })
    fireEvent.focus(screen.getByLabelText('Message'))
    expect(screen.getByRole('region', { name: 'Emoji' })).toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(600))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Emoji' })).not.toBeInTheDocument())
  })

  it('offers skills for an @ word, attaches the pick and keeps the text around the word', async () => {
    const { session } = await open()
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    // Workspace files wait for a route the computer lets phones call.
    type('Look at @comp')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

    // A skill picked from the @ list goes with the message, and its word leaves the text.
    type('Please @rev')
    fireEvent.click(within(await screen.findByRole('listbox', { name: 'Suggestions' })).getByRole('option', { name: 'Skill Code review' }))
    expect(await screen.findByRole('button', { name: 'Remove skill Code review' })).toBeInTheDocument()
    expect(box.value).toBe('Please ')
    type('Please check')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent).toHaveLength(1))
    expect(session().sent[0].options).toMatchObject({ mode: { type: 'skill', skillId: 'skill-review' } })
  })

  it('offers skills for a / in the middle of a message, but not inside a path', async () => {
    await open()
    type('Then /rel')
    expect(within(await screen.findByRole('listbox', { name: 'Suggestions' })).getByRole('option', { name: 'Skill Release notes' })).toBeInTheDocument()
    type('see src/rel')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('lists the commands run lately first for a bare /', async () => {
    await open()
    type('/hel')
    fireEvent.click(within(await screen.findByRole('listbox', { name: 'Commands' })).getByRole('option', { name: '/help' }))
    type('/')
    const options = within(await screen.findByRole('listbox', { name: 'Commands' })).getAllByRole('option')
    expect(options[0]).toHaveAccessibleName('/help, recent')
  })

  it('tags another bot in a bot chat and sends the desktop tag', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
    const input = await screen.findByPlaceholderText('Message Pip', undefined, { timeout: 5000 })
    fireEvent.change(input, { target: { value: 'Ask @ju' } })
    const list = await screen.findByRole('listbox', { name: 'Suggestions' })
    // The chat's own bot is not offered.
    expect(within(list).queryByRole('option', { name: 'Tag Pip' })).not.toBeInTheDocument()
    fireEvent.click(within(list).getByRole('option', { name: 'Tag Juno' }))
    expect((input as HTMLTextAreaElement).value).toBe('Ask @Juno ')
    fireEvent.change(input, { target: { value: 'Ask @Juno about the build' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => {
      const value = (connection as FakeMousseConnection).lastSession!.bots
      expect(value.sent.at(-1)).toMatchObject({ botId: 'bot-inbox', text: 'Ask [@Juno](mousse://bot/bot-release) about the build' })
    })
  })

  it('keeps the brackets around a picked bot, tags only that pick, and keeps it with the draft', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
    const input = await screen.findByPlaceholderText('Message Pip', undefined, { timeout: 5000 }) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: 'see (@Ju) next' } })
    input.setSelectionRange(8, 8)
    fireEvent.select(input)
    fireEvent.click(within(await screen.findByRole('listbox', { name: 'Suggestions' })).getByRole('option', { name: 'Tag Juno' }))
    expect(input.value).toBe('see (@Juno ) next')
    // A second @Juno typed by hand stays text.
    fireEvent.change(input, { target: { value: 'see (@Juno ) next, not @Juno' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => {
      const bots = (connection as FakeMousseConnection).lastSession!.bots
      expect(bots.sent.at(-1)).toMatchObject({ botId: 'bot-inbox', text: 'see ([@Juno](mousse://bot/bot-release) ) next, not @Juno' })
    })
  })

  it('remembers a picked bot with the unsent draft', async () => {
    const first = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
    let input = await screen.findByPlaceholderText('Message Pip', undefined, { timeout: 5000 }) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: 'Ask @ju' } })
    fireEvent.click(within(await screen.findByRole('listbox', { name: 'Suggestions' })).getByRole('option', { name: 'Tag Juno' }))
    await waitFor(() => expect(localStorage.getItem('mousse.composer.botTags.bot:bot-inbox')).toContain('bot-release'))
    first.unmount()
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
    input = await screen.findByPlaceholderText('Message Pip', undefined, { timeout: 5000 }) as HTMLTextAreaElement
    expect(input.value).toBe('Ask @Juno ')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect((connection as FakeMousseConnection).lastSession!.bots.sent.at(-1)).toMatchObject({ text: 'Ask [@Juno](mousse://bot/bot-release)' }))
  })

  describe('a thread’s link in the box', () => {
    const LINK = 'mousse://thread/t-relay'
    const CHIP = threadMention('Relay reconnect backoff')
    const box = () => screen.getByLabelText('Message') as HTMLTextAreaElement

    it('shows the thread’s name and sends the link', async () => {
      const { session } = await open()
      type(`Continue ${LINK}`)
      expect(box().value).toBe(`Continue ${CHIP} `)
      expect(document.querySelector('.m-composer__marks mark')).toHaveTextContent('Relay reconnect b…')
      expect(document.querySelector('.m-composer__marks mark svg')).toBeTruthy()
      type(`Continue ${CHIP} today`)
      const send = vi.spyOn(session(), 'send')
      fireEvent.click(screen.getByRole('button', { name: /^(Send|Queue message|Steer message)$/ }))
      await waitFor(() => expect(send).toHaveBeenCalled())
      expect(send.mock.calls[0]![1]).toBe(`Continue ${LINK} today`)
      expect(box().value).toBe('')
    })

    it('keeps the link in the draft and shows the name again', async () => {
      await open()
      type(`Continue ${LINK} today`)
      await waitFor(() => expect(localStorage.getItem('mousse.composer.draft.node-studio.t-voices')).toBe(`Continue ${LINK} today`))
      cleanup()
      await open()
      expect(box().value).toBe(`Continue ${CHIP} today`)
    })

    it('goes whole with one Backspace, and is copied as the link', async () => {
      await open()
      type(`Continue ${LINK} today`)
      box().setSelectionRange(0, box().value.length)
      const setData = vi.fn()
      fireEvent.copy(box(), { clipboardData: { setData } })
      expect(setData).toHaveBeenCalledWith('text/plain', `Continue ${LINK} today`)
      type(`Continue ${CHIP.slice(0, -1)} today`)
      expect(box().value).toBe('Continue  today')
      expect(document.querySelector('.m-composer__marks')).toBeNull()
    })

    it('stays a link when no computer here lists the thread', async () => {
      await open()
      type('Continue mousse://thread/t-nowhere')
      expect(box().value).toBe('Continue mousse://thread/t-nowhere')
    })
  })

  it('leaves the list alone while an input method composes', async () => {
    await open()
    type('Then /re')
    const box = screen.getByLabelText('Message')
    await screen.findByRole('listbox', { name: 'Suggestions' })
    fireEvent.compositionStart(box)
    fireEvent.keyDown(box, { key: 'Escape' })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(screen.getByRole('listbox', { name: 'Suggestions' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Remove skill/ })).not.toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('listbox', { name: 'Suggestions' })).getAllByRole('option')[0])
    expect(screen.queryByRole('button', { name: /^Remove skill/ })).not.toBeInTheDocument()
    fireEvent.compositionEnd(box)
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('fills the welcome mark as the first message is written', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio' }] })
    await screen.findByRole('group', { name: 'New thread settings' })
    const mark = document.querySelector<HTMLElement>('.m-welcome-mark')!
    expect(mark.style.getPropertyValue('--mark-fill')).toBe('0')
    fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'x'.repeat(50) } })
    await waitFor(() => expect(mark.style.getPropertyValue('--mark-fill')).toBe('0.25'))
  })
})
