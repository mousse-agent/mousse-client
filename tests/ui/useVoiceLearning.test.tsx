import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComputerStore, memoryListsCache } from '../../src/connection/computerStore'
import { createFakeConnection, type FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { ConnectionProvider, useComputer } from '../../src/ui/hooks/connection'
import { STALE_TEXT, useVoiceLearning } from '../../src/ui/hooks/useVoiceLearning'
import { VoiceLearningError } from '../../src/connection/voiceLearning'

type Hook = ReturnType<typeof useVoiceLearning>

describe('useVoiceLearning', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('sends a change at the revision on screen when it was made, not at one read later', async () => {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0, tickMs: 5 }) as FakeMousseConnection
    const seen: Hook[] = []
    function Probe() {
      const hook = useVoiceLearning('node-studio')
      seen.push(hook)
      return <span aria-label="revision">{hook.view.status === 'ready' ? hook.view.state.revision : '-'}</span>
    }
    render(<ConnectionProvider connection={connection} listsCache={memoryListsCache()}><Probe /></ConnectionProvider>)
    await waitFor(() => expect(screen.getByLabelText('revision')).toHaveTextContent('1'))
    const madeAtOne = seen.at(-1)!.change

    // The computer moved on, and the phone read it, before the change made at revision 1 went.
    const speech = connection.sessions.get('node-studio')!.speech
    speech.voiceLearning = { ...speech.voiceLearning!, enabled: false, revision: 2 }
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(screen.getByLabelText('revision')).toHaveTextContent('2'))

    const set = vi.spyOn(speech, 'setLearning')
    act(() => madeAtOne({ enabled: true }))
    await waitFor(() => expect(set).toHaveBeenCalledWith(1, { enabled: true }))
    // So the computer refuses it as stale instead of turning sharing on over what it has now.
    await waitFor(() => expect(seen.at(-1)!.view).toMatchObject({ status: 'ready', message: STALE_TEXT }))
    expect(speech.voiceLearning).toMatchObject({ enabled: false, revision: 2 })
  })

  function setup() {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0, tickMs: 5 }) as FakeMousseConnection
    const seen: Hook[] = []
    let store!: ComputerStore
    function Probe() {
      const hook = useVoiceLearning('node-studio')
      store = useComputer('node-studio').store
      seen.push(hook)
      return <span aria-label="status">{hook.view.status}{hook.view.status === 'ready' ? ` ${hook.view.state.revision}` : ''}</span>
    }
    render(<ConnectionProvider connection={connection} listsCache={memoryListsCache()}><Probe /></ConnectionProvider>)
    return { connection, seen, store: () => store }
  }

  it('forgets the setting when the computer removes this phone', async () => {
    const { seen, store } = setup()
    await waitFor(() => expect(screen.getByLabelText('status')).toHaveTextContent('ready 1'))
    act(() => store().endAccess())
    await waitFor(() => expect(screen.getByLabelText('status')).toHaveTextContent('removed'))
    expect(seen.at(-1)!.view).toEqual({ status: 'removed' })
  })

  it('forgets what an earlier grant read when access is granted again in place, and reads anew', async () => {
    const { connection, seen, store } = setup()
    await waitFor(() => expect(screen.getByLabelText('status')).toHaveTextContent('ready 1'))
    // The phone has seen revision 5 under its first grant.
    const first = connection.sessions.get('node-studio')!.speech
    first.voiceLearning = { ...first.voiceLearning!, enabled: true, revision: 5 }
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(screen.getByLabelText('status')).toHaveTextContent('ready 5'))
    // Access ends and is given again before the screen draws in between: a new grant, with a setting at revision 1.
    act(() => { store().endAccess(); store().paired() })
    await waitFor(() => expect(screen.getByLabelText('status')).toHaveTextContent('ready 1'))
    expect(seen.at(-1)!.view).toMatchObject({ status: 'ready', state: { enabled: false, revision: 1 } })
    expect(connection.sessions.get('node-studio')!.speech).not.toBe(first)
  })

  it('shows nothing on a device that may only read the computer, which has no speech there', async () => {
    vi.spyOn(ComputerStore.prototype, 'speech').mockReturnValue(undefined)
    setup()
    await waitFor(() => expect(screen.getByLabelText('status')).toHaveTextContent('notOwner'))
  })

  it('forgets the setting when this phone is made a reader in place, and shows it again when made the owner’s again', async () => {
    const { seen, store } = setup()
    await waitFor(() => expect(screen.getByLabelText('status')).toHaveTextContent('ready 1'))
    const reader = vi.spyOn(store(), 'speech').mockReturnValue(undefined)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(screen.getByLabelText('status')).toHaveTextContent('notOwner'))
    expect(seen.at(-1)!.view).toEqual({ status: 'notOwner' })
    reader.mockRestore()
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(screen.getByLabelText('status')).toHaveTextContent('ready 1'))
  })

  it('sends nothing from a screen drawn before this phone lost access', async () => {
    const { connection, seen } = setup()
    await waitFor(() => expect(screen.getByLabelText('status')).toHaveTextContent('ready 1'))
    const madeBefore = seen.at(-1)!.change
    const speech = connection.sessions.get('node-studio')!.speech
    vi.spyOn(speech, 'learning').mockRejectedValueOnce(new VoiceLearningError('notOwner', 'Only the owner’s own devices can see Voice Learning on this computer.'))
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(screen.getByLabelText('status')).toHaveTextContent('notOwner'))
    const set = vi.spyOn(speech, 'setLearning')
    act(() => madeBefore({ enabled: true }))
    await act(async () => { await Promise.resolve() })
    expect(set).not.toHaveBeenCalled()
    expect(speech.voiceLearning).toMatchObject({ enabled: false, revision: 1 })
  })
})
