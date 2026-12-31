// A bot's `secret_request` on the phone: its chat shows the same private card as a thread, at once when the bot asks,
// when the chat is opened late and after a reconnect, and the answer goes to the bot, never into the chat.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import type { ComputerBots, ListBot } from '../../src/connection/bots'
import { VIEW_LIVE } from '../../src/connection/liveViews'
import { SecretAnswerSender, SessionSecretRequests } from '../../src/connection/secretRequests'
import { NetError } from '../../src/net/errors'
import { BotChat } from '../../src/ui/bots/BotChat'
import { fakeFollow } from '../../src/ui/dev/fakeFollow'

beforeEach(() => installMatchMedia())

const VALUE = 'made-up-weather-key-1234'
/** As the computer lists it: filed under the thread of the bot's chat, which the phone never asked for. */
const asked = { requestId: 'r-1', threadId: 'home-thread', label: 'Weather API key', reason: 'To read the forecast.', name: 'WEATHER_API_KEY', savedExists: false }
const working: ListBot = {
  id: 'bot-1', name: 'Pip', description: '', look: { colour: 'blue', accessory: 'none' }, state: 'working', stateText: 'Working…', unread: 0,
  createdAt: '2026-11-01T00:00:00.000Z', work: [], threads: [], chat: { activationId: 'a1' }, activity: { icon: 'ask', text: 'asking you for a secret', live: true },
}
const bots = { ...fakeFollow, chat: async () => ({ messages: [] }), markRead: async () => undefined } as unknown as ComputerBots

/** A computer with a bot, as this phone's calls and its live view of the bot's chat see it. */
function computer(refuses?: string, answers?: string) {
  const open: Array<typeof asked & { detached?: true }> = []
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const heard = new Map<string, Set<(note: { type: string; data: unknown }) => void>>()
  const rpc = async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params })
    if (method === 'net.info') return { remote: [], bots: { 'bots.secrets.requests.list': 1 } }
    if (refuses) throw new NetError(refuses as 'bad_request')
    if (method === 'bots.secrets.requests.list') return { requests: [...open] }
    if (answers) return { ok: false, code: answers, error: 'Answer it there.' }
    if (!open.length) return { ok: false, code: 'not_found', error: 'This request has ended.' }
    open.length = 0
    return { ok: true, name: asked.name }
  }
  const session = () => ({
    nodeId: 'n',
    secretRequests: new SessionSecretRequests(rpc, undefined, (place, listener) => {
      const all = heard.get(place) ?? new Set()
      heard.set(place, all.add(listener))
      return () => { all.delete(listener) }
    }),
  })
  const first = session()
  let now = first
  const secrets = new SecretAnswerSender({ attempt: (answer, attempt) => now.secretRequests.send(answer, attempt) })
  const chat = (extra: { bot?: ListBot; live?: boolean; session?: typeof first } = {}) => (
    <BotChat bot={extra.bot ?? working} bots={bots} computerName="studio" nodeId="n" live={extra.live} secrets={secrets} session={'session' in extra ? extra.session : first} />
  )
  return {
    open, calls, chat, session: () => (now = session()),
    listening: () => [...heard.values()].reduce((count, all) => count + all.size, 0),
    tell: (type: string) => act(async () => { for (const all of heard.values()) for (const listener of [...all]) listener({ type, data: {} }) }),
  }
}

const card = () => screen.findByTestId('secret-request-card')
const box = () => screen.getByPlaceholderText('Paste or type the secret')
const bubble = () => document.querySelector('.bot-typing-status')

describe('a secret the bot asks for', () => {
  it('shows its card at once, says what it waits for, and answers the bot', async () => {
    const pip = computer()
    const view = render(pip.chat())
    await waitFor(() => expect(pip.calls.some((call) => call.method === 'bots.secrets.requests.list')).toBe(true))
    expect(screen.queryByTestId('secret-request-card')).toBeNull()
    pip.open.push(asked)
    await pip.tell('secrets.requests.changed')
    expect(await card()).toHaveTextContent('Weather API key')
    expect(bubble()).toHaveTextContent('Asking you for a secret')

    fireEvent.click(await card())
    fireEvent.change(box(), { target: { value: VALUE } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByTestId('secret-request-done')).toHaveTextContent('Weather API key saved')
    expect(pip.calls.filter((call) => call.method === 'bots.secrets.requests.answer')).toEqual([{ method: 'bots.secrets.requests.answer', params: { botId: 'bot-1', window: 'person', requestId: 'r-1', value: VALUE, keep: 'day' } }])
    expect(pip.calls.filter((call) => call.method === 'bots.secrets.requests.list').every((call) => JSON.stringify(call.params) === '{"botId":"bot-1","window":"person"}')).toBe(true)
    expect(document.body.innerHTML).not.toContain(VALUE)

    // The bot went on and finished: nothing of the card stays over the message box.
    view.rerender(pip.chat({ bot: { ...working, state: 'idle', chat: undefined, activity: undefined } }))
    await waitFor(() => expect(screen.queryByTestId('secret-request-done')).toBeNull())
    // Leaving the chat stops listening: what `watch` answers is a function, not a promise.
    view.unmount()
    expect(pip.listening()).toBe(0)
  })

  it('no longer says the bot asks once it went on, and keeps the card', async () => {
    const pip = computer()
    pip.open.push(asked)
    render(pip.chat())
    await card()
    await waitFor(() => expect(bubble()).toHaveTextContent('Asking you for a secret'))
    pip.open.splice(0, 1, { ...asked, detached: true })
    await pip.tell('secrets.requests.changed')
    await waitFor(() => expect(bubble()).toHaveTextContent('Working…'))
    expect(await card()).toHaveTextContent('You can still enter it')
  })

  it('says so when the answer came too late to a bot that no longer works', async () => {
    const pip = computer()
    pip.open.push(asked)
    render(pip.chat({ bot: { ...working, state: 'idle', chat: undefined, activity: undefined } }))
    fireEvent.click(await card())
    fireEvent.change(box(), { target: { value: VALUE } })
    // Mousse on the computer started again meanwhile.
    pip.open.length = 0
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByTestId('secret-request-done')).toHaveTextContent('Weather API key · no longer waiting')
    await pip.tell('secrets.requests.changed')
    expect(screen.getByTestId('secret-request-done')).toHaveTextContent('no longer waiting')
  })

  it('keeps an answer that did not arrive in front of the running work, until it is put away; one that is saved goes behind it', async () => {
    const work = { ...working, work: [{ id: 'w', title: 'Tidy up', status: 'running' as const, startedAt: new Date().toISOString() }] }
    const inFront = () => document.querySelector('.m-box-bar__row:not([hidden])')?.textContent
    const enter = async () => {
      fireEvent.click(await card())
      fireEvent.change(box(), { target: { value: VALUE } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await screen.findByTestId('secret-request-done')
    }
    const pip = computer(undefined, 'forbidden')
    pip.open.push(asked)
    const view = render(pip.chat({ bot: work }))
    await enter()
    expect(inFront()).toContain('Weather API key · Answer it on studio.')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByTestId('secret-request-done')).toBeNull()
    expect(inFront()).toContain('Tidy up')
    view.unmount()

    const juno = computer()
    juno.open.push(asked)
    render(juno.chat({ bot: work }))
    await enter()
    expect(inFront()).toContain('Tidy up')
    expect(screen.getByTestId('secret-request-done')).toHaveTextContent('Weather API key saved')
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
  })

  it('shows the card in a chat opened while the bot already waits', async () => {
    const pip = computer()
    pip.open.push(asked)
    render(pip.chat())
    expect(await card()).toHaveTextContent('Weather API key')
  })

  it('keeps the card and what is being typed over a reconnect, and shows what was asked meanwhile', async () => {
    const pip = computer()
    pip.open.push(asked)
    const view = render(pip.chat())
    fireEvent.click(await card())
    fireEvent.change(box(), { target: { value: VALUE } })
    view.rerender(pip.chat({ live: false, session: undefined }))
    expect(box()).toHaveValue(VALUE)
    pip.open.push({ ...asked, requestId: 'r-2', label: 'Map key', name: 'MAP_KEY' })
    view.rerender(pip.chat({ session: pip.session() }))
    await pip.tell(VIEW_LIVE)
    await waitFor(() => expect(screen.getAllByTestId('secret-request-card')).toHaveLength(2))
    expect(box()).toHaveValue(VALUE)
  })

  it.each(['bad_request', 'forbidden', 'not_found'])('goes on without a card on a computer that refuses the call (%s)', async (code) => {
    const pip = computer(code)
    render(pip.chat())
    await waitFor(() => expect(pip.calls.some((call) => call.method === 'bots.secrets.requests.list')).toBe(true))
    await pip.tell('secrets.requests.changed')
    expect(bubble()).toHaveTextContent('Working…')
    expect(screen.queryByTestId('secret-request-card')).toBeNull()
  })
})
