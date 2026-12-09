import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia } from './helpers'
import { createFakeConnection, type FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { ThreadTitleBar } from '../../src/ui/components/ThreadTitleBar'
import { modelSelection, useThreadSettings } from '../../src/ui/hooks/useThreadSettings'
import { ModelSheet, modelLabel } from '../../src/ui/components/ComposerSheets'
import { instanceBadges, listingFor, listingModels } from '../../src/ui/lib/providerListings'
import type { ComputerSession, ThreadDetails } from '../../src/connection/types'

describe('composerSwitch', () => {
  beforeEach(() => installMatchMedia())

  function TitleBar({ session, threadId }: { session: ComputerSession; threadId: string }) {
    const settings = useThreadSettings(session, threadId)
    return <ThreadTitleBar header={{ title: threadId }} settings={settings} wide={false} />
  }

  describe('a title bar that moves to another thread', () => {
    it('ignores a settings read of the thread it left', async () => {
      const connection = createFakeConnection({ signedIn: true, latencyMs: 0 }) as FakeMousseConnection
      const session = await connection.openComputer('node-studio')
      await session.setThreadModel('t-voices', { instanceId: 'pi:openai', llmProvider: 'openai', model: 'gpt-5.5:high' })
      const read = session.getThread.bind(session)
      let leave: () => void = () => undefined
      vi.spyOn(session, 'getThread').mockImplementation((id) => id === 't-voices'
        ? new Promise<ThreadDetails>((resolve) => { leave = () => resolve(read(id)) })
        : read(id))
      const view = (id: string) => <TitleBar session={session} threadId={id} />
      const { rerender } = render(view('t-voices'))
      await screen.findByRole('button', { name: /^Thread settings: / })
      rerender(view('t-relay'))
      await waitFor(() => expect(screen.getByRole('button', { name: /^Thread settings: Opus 4\.8/ })).toBeInTheDocument())
      leave()
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(screen.getByRole('button', { name: /^Thread settings: Opus 4\.8/ })).toBeInTheDocument()
    })
  })
})

describe('threadSettingsSaves', () => {
  beforeEach(() => installMatchMedia())

  it('takes back a refused model pick even when the access mode was changed while it was being saved', async () => {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0 }) as FakeMousseConnection
    const session = await connection.openComputer('node-studio')
    let refuse: () => void = () => undefined
    vi.spyOn(session, 'setThreadModel').mockImplementation(() => new Promise((_, reject) => { refuse = () => reject(new Error('That model is no longer offered.')) }))
    const { result } = renderHook(() => useThreadSettings(session, 't-voices'))
    await waitFor(() => expect(result.current.ready).toBe(true))
    act(() => result.current.selectModel('openai', 'gpt-5.5:high', 'pi:openai'))
    expect(result.current.modelId).toBe('gpt-5.5:high')
    act(() => result.current.selectAccess('full'))
    await waitFor(async () => expect((await session.getThread('t-voices')).permissionMode).toBe('full'))
    act(() => refuse())
    await waitFor(() => expect(result.current.modelId).toBe('claude-opus-4-8:high'))
    expect(result.current.instanceId).toBe('pi:anthropic')
    expect(result.current.permission?.mode).toBe('full')
  })

  it('reads the thread again on reconnect when the read after a failed pick does not get through', async () => {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0 }) as FakeMousseConnection
    const session = await connection.openComputer('node-studio')
    const states: Array<(state: string) => void> = []
    const listen = session.onStateChange.bind(session)
    vi.spyOn(session, 'onStateChange').mockImplementation((listener) => { states.push(listener as (state: string) => void); return listen(listener) })
    vi.spyOn(session, 'setThreadModel').mockRejectedValue(new Error('That model is no longer offered.'))
    const { result } = renderHook(() => useThreadSettings(session, 't-voices'))
    await waitFor(() => expect(result.current.ready).toBe(true))
    const read = session.getThread.bind(session)
    const reads = vi.spyOn(session, 'getThread').mockRejectedValueOnce(new Error('offline'))
    act(() => result.current.selectModel('openai', 'gpt-5.5:high', 'pi:openai'))
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(1))
    reads.mockImplementation(read)
    act(() => { for (const listener of states) listener('open') })
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
  })
})

describe('modelSections', () => {
  const providers = [
    { id: 'claude', instanceId: 'pi:claude', label: 'Claude', models: [{ id: 'claude-opus-4-8', label: 'Claude Opus 4.8' }] },
    { id: 'openai', instanceId: 'pi:openai', label: 'OpenAI', models: [{ id: 'gpt-5.5', label: 'GPT 5.5' }] },
    { id: 'openai', instanceId: 'pi:openai-work', label: 'OpenAI (work)', models: [{ id: 'gpt-5.5', label: 'GPT 5.5' }] },
  ]

  describe('Model picker sections', () => {
    it('heads each provider account with its mark, and names the account only where a provider has several', () => {
      render(<ModelSheet open onClose={() => undefined} providers={providers} favorites={new Set()} onToggleFavorite={() => undefined} onSelect={() => undefined} />)
      const menu = screen.getByRole('menu', { name: 'Models' })
      expect(within(menu).getAllByRole('heading').map((heading) => heading.lastChild?.textContent)).toEqual(['Claude', 'OpenAI', 'OpenAI (work)'])
      const claude = within(menu).getByRole('menuitemradio', { name: /Opus 4.8, Claude/ })
      expect(claude.textContent).not.toContain('Claude ·')
      const work = within(menu).getAllByRole('menuitemradio', { name: /GPT 5.5/ })[1]!
      expect(work.textContent).toContain('OpenAI (work)')
    })
  })
})

describe('modelAccounts', () => {
  // Two accounts of Claude Code, the Anthropic API (a logo of its own), and Antigravity serving Claude and Gemini.
  const providers = [
    { id: 'anthropic', instanceId: 'pi:anthropic', label: 'Anthropic', models: [{ id: 'claude-opus-4-8', label: 'Claude Opus 4.8' }] },
    { id: 'claude', instanceId: 'claude', label: 'Claude Code', models: [{ id: 'claude-opus-4-8', label: 'Claude Opus 4.8' }] },
    { id: 'claude', instanceId: 'claude:work', label: 'Claude Code 2', models: [{ id: 'claude-opus-4-8', label: 'Claude Opus 4.8' }] },
    { id: 'antigravity', instanceId: 'antigravity', label: 'Antigravity', models: [{ id: 'gemini-3-pro', label: 'Gemini 3 Pro' }, { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }] },
  ]
  const sheet = (props: Partial<Parameters<typeof ModelSheet>[0]> = {}) => (
    <ModelSheet open onClose={() => undefined} providers={providers} favorites={new Set()} onToggleFavorite={() => undefined} onSelect={() => undefined} {...props} />
  )
  const rows = () => within(screen.getByRole('menu', { name: 'Models' })).getAllByRole('menuitemradio')
  const checked = () => rows().filter((row) => row.getAttribute('aria-checked') === 'true').map((row) => row.getAttribute('aria-label'))
  const mark = (element: HTMLElement) => element.querySelector('[data-mark]')?.getAttribute('data-mark')

  describe('Model picker accounts', () => {
    it('marks the pick only under the account it runs on', () => {
      const { rerender } = render(sheet({ providerId: 'claude', instanceId: 'claude:work', modelId: 'claude-opus-4-8' }))
      expect(checked()).toEqual(['Claude Opus 4.8, Claude Code 2'])
      // A selection that names no account runs on the provider's first.
      rerender(sheet({ providerId: 'claude', modelId: 'claude-opus-4-8' }))
      expect(checked()).toEqual(['Claude Opus 4.8, Claude Code'])
    })

    it('picks a model on the account of its row', () => {
      const onSelect = vi.fn()
      render(sheet({ onSelect }))
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Claude Opus 4.8, Claude Code 2' }))
      expect(onSelect).toHaveBeenCalledWith('claude', 'claude-opus-4-8', 'claude:work')
    })

    it('names the account under each model where another account shares its logo, and badges the later one', () => {
      render(sheet())
      const own = screen.getByRole('menuitemradio', { name: 'Claude Opus 4.8, Claude Code' })
      const work = screen.getByRole('menuitemradio', { name: 'Claude Opus 4.8, Claude Code 2' })
      expect(own.querySelector('.m-option__detail')?.textContent).toBe('Claude Code')
      expect(work.querySelector('.m-option__detail')?.textContent).toBe('Claude Code 2')
      expect(own.querySelector('.m-listing-mark__badge')).toBeNull()
      expect(work.querySelector('.m-listing-mark__badge')?.textContent).toBe('2')
      // A provider with a logo of its own needs no name under its models.
      expect(screen.getByRole('menuitemradio', { name: 'Claude Opus 4.8, Anthropic' }).querySelector('.m-option__detail')).toBeNull()
      // The rail has one tab per account, each filtering to that account alone.
      fireEvent.click(screen.getByRole('tab', { name: 'Claude Code 2' }))
      expect(rows().map((row) => row.getAttribute('aria-label'))).toEqual(['Claude Opus 4.8, Claude Code 2'])
    })

    it('tells apart two accounts of the same name by the badge', () => {
      const twins = [providers[1]!, { ...providers[2]!, label: 'Claude Code' }]
      render(<ModelSheet open onClose={() => undefined} providers={twins} favorites={new Set()} onToggleFavorite={() => undefined} onSelect={() => undefined} />)
      const later = screen.getByRole('menuitemradio', { name: 'Claude Opus 4.8, Claude Code (CC)' })
      expect(later.querySelector('.m-listing-mark__badge')?.textContent).toBe('CC')
      expect(screen.getByRole('menuitemradio', { name: 'Claude Opus 4.8, Claude Code' })).toBeInTheDocument()
    })

    it('never repeats a badge under one logo', () => {
      const triplets = [providers[1]!, { ...providers[2]!, label: 'Claude Code' }, { ...providers[2]!, instanceId: 'claude:home', label: 'Claude Code' }]
      expect([...instanceBadges(triplets).values()]).toEqual(['CC', '3'])
    })

    it('shows the provider’s own icon on every row, heading and tab, whoever made the model', () => {
      render(sheet())
      const claude = screen.getByRole('menuitemradio', { name: 'Claude Sonnet 4.6, Antigravity' })
      expect(mark(claude)).toBe('antigravity')
      // The maker is named instead, since the icon no longer shows it.
      expect(claude.querySelector('.m-option__detail')?.textContent).toBe('Anthropic')
      expect(mark(screen.getByRole('menuitemradio', { name: 'Gemini 3 Pro, Antigravity' }))).toBe('antigravity')
      expect(mark(screen.getByRole('menuitemradio', { name: 'Claude Opus 4.8, Anthropic' }))).toBe('anthropic')
      expect(mark(screen.getByRole('heading', { name: 'Antigravity' }))).toBe('antigravity')
      expect(mark(screen.getByRole('tab', { name: 'Antigravity' }))).toBe('antigravity')
    })

    it('stars a model on one account, and splits a star kept from before favorites were per account', () => {
      const onToggleFavorite = vi.fn()
      const { rerender } = render(sheet({ onToggleFavorite }))
      const star = () => within(screen.getByRole('menuitemradio', { name: 'Claude Opus 4.8, Claude Code 2' }).parentElement!).getByRole('button', { name: /favorites/ })
      fireEvent.click(star())
      expect(onToggleFavorite.mock.calls).toEqual([['account:instance:claude:work:claude:Claude Opus 4.8']])

      // An older star names the provider: every account shows it, and unstarring one keeps it on the others.
      onToggleFavorite.mockClear()
      rerender(sheet({ onToggleFavorite, favorites: new Set(['claude:claude:Claude Opus 4.8']) }))
      const starred = screen.getAllByRole('button', { name: 'Remove Claude Opus 4.8 from favorites' })
      expect(starred).toHaveLength(2)
      fireEvent.click(star())
      expect(onToggleFavorite.mock.calls.flat()).toEqual(['claude:claude:Claude Opus 4.8', 'account:instance:claude:claude:Claude Opus 4.8'])
    })

    it('keeps an older shared star on an account whose models are not listed right now', () => {
      const onToggleFavorite = vi.fn()
      const resting = [providers[1]!, { ...providers[2]!, models: [] }]
      render(<ModelSheet open onClose={() => undefined} providers={resting} favorites={new Set(['claude:claude:Claude Opus 4.8'])} onToggleFavorite={onToggleFavorite} onSelect={() => undefined} />)
      fireEvent.click(screen.getByRole('button', { name: 'Remove Claude Opus 4.8 from favorites' }))
      expect(onToggleFavorite.mock.calls.flat()).toEqual(['claude:claude:Claude Opus 4.8', 'account:instance:claude:work:claude:Claude Opus 4.8'])
    })

    it('takes no other account in place of a saved one that is no longer listed', () => {
      expect(listingFor(providers, 'claude', 'claude:gone')).toBeUndefined()
      // Ids are compared exactly as the computer sent them.
      expect(listingFor(providers, 'claude', ' claude:work ')).toBeUndefined()
      expect(modelLabel(providers, 'claude', 'claude-opus-4-8:high', 'claude:gone')).toEqual({ title: 'Opus 4.8' })
      render(sheet({ providerId: 'claude', instanceId: 'claude:gone', modelId: 'claude-opus-4-8:high' }))
      expect(checked()).toEqual([])
      // No reasoning levels to change without picking an account first.
      expect(screen.queryByRole('radiogroup', { name: /^Reasoning/ })).not.toBeInTheDocument()
    })

    it('does not mark an unnamed listing for a saved account whose models are not listed right now', () => {
      const unnamed = { id: 'claude', label: 'Claude Code', models: [{ id: 'claude-opus-4-8', label: 'Claude Opus 4.8' }] }
      const resting = { id: 'claude', instanceId: 'claude:work', label: 'Claude Code 2', models: [] }
      render(<ModelSheet open onClose={() => undefined} providers={[unnamed, resting]} providerId="claude" instanceId="claude:work" modelId="claude-opus-4-8" favorites={new Set()} onToggleFavorite={() => undefined} onSelect={() => undefined} />)
      expect(rows().map((row) => row.getAttribute('aria-label'))).toEqual(['Claude Opus 4.8, Claude Code'])
      expect(checked()).toEqual([])
    })

    it('keeps a pick from a row that names no account without an account, even where a named one is listed first', () => {
      const onSelect = vi.fn()
      const mixed = [providers[2]!, { id: 'claude', label: 'Claude Code (local)', models: [{ id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' }] }]
      render(<ModelSheet open onClose={() => undefined} providers={mixed} favorites={new Set()} onToggleFavorite={() => undefined} onSelect={onSelect} />)
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Claude Haiku 4.5, Claude Code (local)' }))
      expect(onSelect).toHaveBeenCalledWith('claude', 'claude-haiku-4-5', undefined)
      expect(modelSelection('claude', 'claude-haiku-4-5')).toEqual({ llmProvider: 'claude', model: 'claude-haiku-4-5' })
      expect(modelSelection('claude', 'claude-opus-4-8', 'claude:work')).toEqual({ instanceId: 'claude:work', llmProvider: 'claude', model: 'claude-opus-4-8' })
    })

    it('keeps an account whose id is its provider’s apart from the provider’s unnamed listing, and reads all of an account’s rows', () => {
      const onSelect = vi.fn()
      const mixed = [
        { id: 'claude', label: 'Claude Code (local)', models: [{ id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' }] },
        { id: 'claude', instanceId: 'claude', label: 'Claude Code', models: [{ id: 'claude-opus-4-8', label: 'Claude Opus 4.8' }] },
        { id: 'claude', instanceId: 'claude', label: 'Claude Code', models: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', efforts: ['low', 'high'] }] },
      ]
      expect(listingModels(mixed, 'claude', 'claude').map((model) => model.id)).toEqual(['claude-opus-4-8', 'claude-sonnet-4-6'])
      render(<ModelSheet open onClose={() => undefined} providers={mixed} providerId="claude" instanceId="claude" modelId="claude-sonnet-4-6:high" favorites={new Set()} onToggleFavorite={() => undefined} onSelect={onSelect} />)
      expect(within(screen.getByRole('menu', { name: 'Models' })).getAllByRole('heading').map((heading) => heading.lastChild?.textContent)).toEqual(['Claude Code (local)', 'Claude Code'])
      expect(checked()).toEqual(['Claude Sonnet 4.6, Claude Code'])
      // The levels come from the account's second row.
      expect(screen.getByRole('radiogroup', { name: 'Reasoning for Sonnet 4.6' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Claude Opus 4.8, Claude Code' }))
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Claude Haiku 4.5, Claude Code (local)' }))
      expect(onSelect.mock.calls.map((call) => call[2])).toEqual(['claude', undefined])
    })

    it('finds the named account before a listing of its provider that names none', () => {
      const mixed = [
        { id: 'claude', label: 'Claude Code', models: [{ id: 'claude-opus-4-8', label: 'Claude Opus 4.8', efforts: ['low', 'high'] }] },
        { id: 'claude', instanceId: 'claude:work', label: 'Claude Code 2', models: [{ id: 'claude-opus-4-8', label: 'Claude Opus 4.8', efforts: ['low', 'medium', 'high', 'max'] }] },
      ]
      expect(listingFor(mixed, 'claude', 'claude:work')).toBe(mixed[1])
      expect(listingFor(mixed, 'claude')).toBe(mixed[0])
      render(<ModelSheet open onClose={() => undefined} providers={mixed} providerId="claude" instanceId="claude:work" modelId="claude-opus-4-8:high" favorites={new Set()} onToggleFavorite={() => undefined} onSelect={() => undefined} />)
      expect(checked()).toEqual(['Claude Opus 4.8, Claude Code 2'])
      // The reasoning levels are the named account's.
      expect(within(screen.getByRole('radiogroup', { name: 'Reasoning for Opus 4.8' })).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Off', 'Low', 'Medium', 'High', 'Max'])
    })
  })
})
