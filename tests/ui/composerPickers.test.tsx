import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia } from './helpers'
import { createFakeConnection, type FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { ThreadTitleBar } from '../../src/ui/components/ThreadTitleBar'
import { useThreadSettings } from '../../src/ui/hooks/useThreadSettings'
import { ModelSheet } from '../../src/ui/components/ComposerSheets'
import { accountOf, instanceBadges } from '../../src/ui/lib/providerListings'
import { describeChoice, pickEffort, pickSpeed, pickVariant } from '../../src/ui/lib/modelChoice'
import { groupModelsByFamily } from '../../src/ui/lib/modelVariants'
import { NetError } from '../../src/net/errors'
import type { ComputerSession, LlmProviderOption, ThreadDetails } from '../../src/connection/types'

const model = (id: string, label: string, efforts: string[] = [], extra: Partial<LlmProviderOption['models'][number]> = {}) => ({ id, label, efforts, ...extra })

function TitleBar({ session, threadId, onCopyReference = vi.fn() }: { session: ComputerSession; threadId: string; onCopyReference?: () => void }) {
  const settings = useThreadSettings(session, threadId)
  return <ThreadTitleBar header={{ title: threadId }} scroller={{ current: null }} settings={settings} onFork={vi.fn()} onCopyReference={onCopyReference} wide={false} />
}

async function studio() {
  const connection = createFakeConnection({ signedIn: true, latencyMs: 0 }) as FakeMousseConnection
  return connection.openComputer('node-studio')
}

describe('composerSwitch', () => {
  beforeEach(() => installMatchMedia())

  describe('a title bar that moves to another thread', () => {
    it('ignores a settings read of the thread it left', async () => {
      const session = await studio()
      await session.setThreadModel('t-voices', { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' })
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

describe('Copy reference', () => {
  beforeEach(() => installMatchMedia())

  it('is in the Thread sheet, which closes', async () => {
    const copy = vi.fn()
    render(<TitleBar session={await studio()} threadId="t-voices" onCopyReference={copy} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Thread settings: / }))
    fireEvent.click(screen.getByRole('button', { name: 'Copy reference' }))
    expect(copy).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Thread' })).not.toBeInTheDocument())
  })
})

describe('reasoningLevel', () => {
  beforeEach(() => installMatchMedia())

  it('changes a thread’s reasoning level on the computer, the level apart from the model id', async () => {
    const session = await studio()
    const saves = vi.spyOn(session, 'setThreadModel')
    render(<TitleBar session={session} threadId="t-voices" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Thread settings: Opus 4\.8, High effort/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Model, / })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: /^Model, / }))
    const levels = await screen.findByRole('radiogroup', { name: 'Reasoning for Opus 4.8' })
    await waitFor(() => expect(within(levels).getByRole('radio', { name: 'Low' }).closest('fieldset')).toBeEnabled())
    fireEvent.click(within(levels).getByRole('radio', { name: 'Low' }))
    await waitFor(() => expect(saves).toHaveBeenCalledWith('t-voices', { instanceId: 'pi:anthropic', model: 'claude-opus-4-8', effort: 'low' }))
    // The computer took it (the fake refuses an id it doesn't list, as the real one does).
    await waitFor(async () => expect((await session.getThread('t-voices')).model).toEqual({ instanceId: 'pi:anthropic', model: 'claude-opus-4-8', effort: 'low' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Thread settings: Opus 4\.8, Low effort/ })).toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps the level on another model that takes it, and drops one it doesn’t', () => {
    const account = { id: 'anthropic', instanceId: 'pi:anthropic', label: 'Anthropic', models: [
      model('claude-opus-4-8', 'Claude Opus 4.8', ['low', 'high', 'max']),
      model('claude-sonnet-4-6', 'Claude Sonnet 4.6', ['low', 'high']),
      model('claude-haiku-4-5', 'Claude Haiku 4.5'),
    ] }
    const families = groupModelsByFamily(account.id, account.models)
    const family = (label: string) => families.find((entry) => entry.familyLabel === label)!
    const opus = { instanceId: 'pi:anthropic', model: 'claude-opus-4-8', effort: 'high' }
    expect(pickVariant(account, family('Claude Sonnet 4.6'), opus)).toEqual({ instanceId: 'pi:anthropic', model: 'claude-sonnet-4-6', effort: 'high' })
    expect(pickVariant(account, family('Claude Sonnet 4.6'), { ...opus, effort: 'max' })).toEqual({ instanceId: 'pi:anthropic', model: 'claude-sonnet-4-6' })
    expect(pickVariant(account, family('Claude Haiku 4.5'), opus)).toEqual({ instanceId: 'pi:anthropic', model: 'claude-haiku-4-5' })
    expect(pickEffort(opus, 'off')).toEqual({ ...opus, effort: 'off' })
  })

  it('offers Off first unless the model says thinking can’t be turned off, and shows the model’s default level', () => {
    const providers = [{ id: 'openai', instanceId: 'pi:openai', label: 'OpenAI', models: [
      model('gpt-5.5', 'GPT 5.5', ['low', 'high'], { defaultEffort: 'low' }),
      model('o9', 'O9', ['low', 'high'], { thinkingOff: false }),
    ] }]
    expect(describeChoice(providers, { instanceId: 'pi:openai', model: 'gpt-5.5' })).toMatchObject({ levels: ['off', 'low', 'high'], level: 'low' })
    expect(describeChoice(providers, { instanceId: 'pi:openai', model: 'o9', effort: 'high' })).toMatchObject({ levels: ['low', 'high'], level: 'high' })
    // A stored level the model no longer takes reads as its default.
    expect(describeChoice(providers, { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'max' })).toMatchObject({ level: 'low' })
    expect(describeChoice(providers, { instanceId: 'pi:openai', model: 'o9', effort: 'off' }).level).toBeUndefined()
  })

  it('switches speed between listed variants and keeps the level', () => {
    const providers = [{ id: 'anthropic', instanceId: 'pi:anthropic', label: 'Anthropic', models: [
      model('claude-opus-4-8', 'Claude Opus 4.8', ['low', 'high']),
      model('claude-opus-4-8:fast', 'Claude Opus 4.8 (fast)', ['low', 'high'], { speed: 'fast' }),
    ] }]
    const choice = { instanceId: 'pi:anthropic', model: 'claude-opus-4-8', effort: 'high' }
    const view = describeChoice(providers, choice)
    expect(view.speedToggle).toEqual({ active: false, target: 'claude-opus-4-8:fast' })
    expect(pickSpeed(providers, choice, view.speedToggle!.target)).toEqual({ instanceId: 'pi:anthropic', model: 'claude-opus-4-8:fast', effort: 'high' })
    // Picking the family again keeps its speed.
    const [family] = groupModelsByFamily('anthropic', providers[0]!.models)
    expect(pickVariant(providers[0]!, family!, { ...choice, model: 'claude-opus-4-8:fast' })?.model).toBe('claude-opus-4-8:fast')
    expect(pickVariant(providers[0]!, family!, undefined)?.model).toBe('claude-opus-4-8')
  })
})

describe('threadSettingsSaves', () => {
  beforeEach(() => installMatchMedia())

  it('takes back a refused model pick and shows why', async () => {
    const session = await studio()
    let refuse: () => void = () => undefined
    vi.spyOn(session, 'setThreadModel').mockImplementation(() => new Promise((_, reject) => { refuse = () => reject(new Error('That model is no longer offered.')) }))
    const { result } = renderHook(() => useThreadSettings(session, 't-voices'))
    await waitFor(() => expect(result.current.ready).toBe(true))
    act(() => result.current.selectModel({ instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' }))
    expect(result.current.choice).toEqual({ instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' })
    act(() => refuse())
    await waitFor(() => expect(result.current.choice).toEqual({ instanceId: 'pi:anthropic', model: 'claude-opus-4-8', effort: 'high' }))
    expect(result.current.error).toBe('That model is no longer offered.')
  })

  it('keeps the model and says why when the picked one doesn’t have the thread’s mode', async () => {
    const session = await studio()
    const { result } = renderHook(() => useThreadSettings(session, 't-voices'))
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.access).toBe('accept_edits')
    act(() => result.current.selectModel({ instanceId: 'antigravity', model: 'gemini-3-pro' }))
    await waitFor(() => expect(result.current.error).toBe('Antigravity has no Auto-accept edits.'))
    expect(result.current.forkOnto).toMatchObject({ permissionMode: 'ask', model: { instanceId: 'antigravity' } })
    expect(result.current.choice?.instanceId).toBe('pi:anthropic')
  })

  it('reads the thread when the computer can’t confirm a pick, and says nothing when the thread holds it', async () => {
    const session = await studio()
    const save = session.setThreadModel.bind(session)
    vi.spyOn(session, 'setThreadModel').mockImplementation(async (threadId, choice) => {
      await save(threadId, choice)
      throw new NetError('outcome_uncertain')
    })
    const { result } = renderHook(() => useThreadSettings(session, 't-voices'))
    await waitFor(() => expect(result.current.ready).toBe(true))
    const reads = vi.spyOn(session, 'getThread')
    act(() => result.current.selectModel({ instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'low' }))
    await waitFor(() => expect(reads).toHaveBeenCalled())
    await waitFor(() => expect(result.current.choice).toEqual({ instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'low' }))
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.error).toBeUndefined()
  })

  it('says the computer couldn’t confirm a pick the thread doesn’t hold', async () => {
    const session = await studio()
    vi.spyOn(session, 'setThreadModel').mockRejectedValue(new NetError('outcome_uncertain'))
    const { result } = renderHook(() => useThreadSettings(session, 't-voices'))
    await waitFor(() => expect(result.current.ready).toBe(true))
    act(() => result.current.selectModel({ instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'low' }))
    await waitFor(() => expect(result.current.error).toBe('The computer couldn’t confirm this. Try again.'))
    expect(result.current.choice).toEqual({ instanceId: 'pi:anthropic', model: 'claude-opus-4-8', effort: 'high' })
  })

  it('reads the thread again on reconnect when the read after an unconfirmed pick does not get through', async () => {
    const session = await studio()
    const states: Array<(state: string) => void> = []
    const listen = session.onStateChange.bind(session)
    vi.spyOn(session, 'onStateChange').mockImplementation((listener) => { states.push(listener as (state: string) => void); return listen(listener) })
    vi.spyOn(session, 'setThreadModel').mockRejectedValue(new NetError('outcome_uncertain'))
    const { result } = renderHook(() => useThreadSettings(session, 't-voices'))
    await waitFor(() => expect(result.current.ready).toBe(true))
    const read = session.getThread.bind(session)
    const reads = vi.spyOn(session, 'getThread').mockRejectedValueOnce(new Error('offline'))
    act(() => result.current.selectModel({ instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' }))
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(1))
    reads.mockImplementation(read)
    act(() => { for (const listener of states) listener('open') })
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
  })
})

describe('modelSections', () => {
  const providers = [
    { id: 'claude', instanceId: 'pi:claude', label: 'Claude', models: [model('claude-opus-4-8', 'Claude Opus 4.8')] },
    { id: 'openai', instanceId: 'pi:openai', label: 'OpenAI', models: [model('gpt-5.5', 'GPT 5.5')] },
    { id: 'openai', instanceId: 'pi:openai-work', label: 'OpenAI (work)', models: [model('gpt-5.5', 'GPT 5.5')] },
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
  const providers: LlmProviderOption[] = [
    { id: 'anthropic', instanceId: 'pi:anthropic', label: 'Anthropic', models: [model('claude-opus-4-8', 'Claude Opus 4.8')] },
    { id: 'claude', instanceId: 'claude', label: 'Claude Code', models: [model('claude-opus-4-8', 'Claude Opus 4.8')] },
    { id: 'claude', instanceId: 'claude:work', label: 'Claude Code 2', models: [model('claude-opus-4-8', 'Claude Opus 4.8', ['low', 'medium', 'high', 'max'])] },
    { id: 'antigravity', instanceId: 'antigravity', label: 'Antigravity', models: [model('gemini-3-pro', 'Gemini 3 Pro'), model('claude-sonnet-4-6', 'Claude Sonnet 4.6')] },
  ]
  const sheet = (props: Partial<Parameters<typeof ModelSheet>[0]> = {}) => (
    <ModelSheet open onClose={() => undefined} providers={providers} favorites={new Set()} onToggleFavorite={() => undefined} onSelect={() => undefined} {...props} />
  )
  const rows = () => within(screen.getByRole('menu', { name: 'Models' })).getAllByRole('menuitemradio')
  const checked = () => rows().filter((row) => row.getAttribute('aria-checked') === 'true').map((row) => row.getAttribute('aria-label'))
  const mark = (element: HTMLElement) => element.querySelector('[data-mark]')?.getAttribute('data-mark')

  describe('Model picker accounts', () => {
    it('marks the pick only under the account it runs on, with that account’s levels', () => {
      render(sheet({ choice: { instanceId: 'claude:work', model: 'claude-opus-4-8', effort: 'high' } }))
      expect(checked()).toEqual(['Claude Opus 4.8, Claude Code 2'])
      expect(within(screen.getByRole('radiogroup', { name: 'Reasoning for Opus 4.8' })).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Off', 'Low', 'Medium', 'High', 'Max'])
    })

    it('picks a model on the account of its row', () => {
      const onSelect = vi.fn()
      render(sheet({ onSelect }))
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Claude Opus 4.8, Claude Code 2' }))
      expect(onSelect).toHaveBeenCalledWith({ instanceId: 'claude:work', model: 'claude-opus-4-8' })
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

    it('stars a model on one account', () => {
      const onToggleFavorite = vi.fn()
      const { rerender } = render(sheet({ onToggleFavorite }))
      const star = () => within(screen.getByRole('menuitemradio', { name: 'Claude Opus 4.8, Claude Code 2' }).parentElement!).getByRole('button', { name: /favorites/ })
      fireEvent.click(star())
      expect(onToggleFavorite.mock.calls).toEqual([['account:claude:work:claude:Claude Opus 4.8']])
      rerender(sheet({ onToggleFavorite, favorites: new Set(['account:claude:work:claude:Claude Opus 4.8']) }))
      expect(screen.getAllByRole('button', { name: 'Remove Claude Opus 4.8 from favorites' })).toHaveLength(1)
    })

    it('takes no other account in place of a saved one that is no longer listed', () => {
      expect(accountOf(providers, 'claude:gone')).toBeUndefined()
      // Ids are compared exactly as the computer sent them.
      expect(accountOf(providers, ' claude:work ')).toBeUndefined()
      const gone = { instanceId: 'claude:gone', model: 'claude-opus-4-8', effort: 'high' }
      expect(describeChoice(providers, gone)).toEqual({ title: 'claude-opus-4-8', fast: false, levels: [] })
      render(sheet({ choice: gone }))
      expect(checked()).toEqual([])
      // No reasoning levels to change without picking an account first.
      expect(screen.queryByRole('radiogroup', { name: /^Reasoning/ })).not.toBeInTheDocument()
    })
  })
})
