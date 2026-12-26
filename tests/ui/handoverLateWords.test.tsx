// Words of a send that settles after its computer's phone changed hands (`handOverComposers`) were the last person's:
// they go back to no message box. The same person's, or another computer's, still come back.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Composer } from '../../src/ui/components/Composer'
import { handOverComposers, loadDraft, noteComputerBots, resetHandovers } from '../../src/ui/lib/composerPrefs'
import { installMatchMedia } from './helpers'

beforeEach(() => {
  localStorage.clear()
  resetHandovers()
  installMatchMedia()
})
afterEach(cleanup)

/** A composer of `draftKey` while a reply runs: its steer waits until the test says how it went. */
function steering(draftKey: string) {
  let settle!: (steered: boolean) => void
  const onSteer = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve }))
  const controls = { skills: [], commands: [{ name: 'steer', description: 'Inject guidance mid-turn', argsHint: '<prompt>' }] }
  const view = render(<Composer active sendMode="steer" draftKey={draftKey} controls={controls} onSend={async () => true} onStop={() => undefined} onSteer={onSteer} />)
  const steer = (words: string) => {
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: words } })
    fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
  }
  return { view, steer, onSteer, fail: () => act(async () => settle(false)) }
}

it('puts no words of a steer back that fails after the phone changed hands, on screen or in the draft', async () => {
  const { view, steer, fail } = steering('node-studio.t1')
  steer('Use the cached icons')
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  handOverComposers('node-studio', [])
  await fail()
  expect(screen.getByLabelText('Message')).toHaveValue('')
  view.unmount()
  expect(loadDraft('node-studio.t1')).toBe('')
})

it('puts none in the draft either when the box went meanwhile', async () => {
  const { view, steer, fail } = steering('node-studio.t2')
  steer('Use the cached icons')
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  view.unmount()
  handOverComposers('node-studio', [])
  await fail()
  expect(loadDraft('node-studio.t2')).toBe('')
})

it('puts them back for the same person, and for another computer whose phone changed hands', async () => {
  const { steer, fail } = steering('node-laptop.t1')
  steer('Use the cached icons')
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  handOverComposers('node-studio', [])
  await fail()
  expect(screen.getByLabelText('Message')).toHaveValue('Use the cached icons')
})

it('puts back the words of the next person, sent after the handover, also once a bot chat of that computer opened', async () => {
  handOverComposers('node-studio', [])
  const { steer, fail } = steering('node-studio.t3')
  steer('Mine, after the handover')
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  noteComputerBots('node-studio', ['bot-inbox'])
  await fail()
  expect(screen.getByLabelText('Message')).toHaveValue('Mine, after the handover')
})

it('neither steers again nor puts back the words of a /steer that fails after the phone changed hands', async () => {
  const { view, steer, onSteer, fail } = steering('node-studio.t4')
  steer('/steer Use the cached icons')
  await waitFor(() => expect(onSteer).toHaveBeenCalledTimes(1))
  handOverComposers('node-studio', [])
  await fail()
  expect(onSteer).toHaveBeenCalledTimes(1)
  expect(screen.getByLabelText('Message')).toHaveValue('')
  view.unmount()
  expect(loadDraft('node-studio.t4')).toBe('')
})

it('steers a failed /steer again for the same person, and puts it back when that fails too', async () => {
  const { steer, onSteer, fail } = steering('node-studio.t5')
  steer('/steer Use the cached icons')
  await waitFor(() => expect(onSteer).toHaveBeenCalledTimes(1))
  await fail()
  await waitFor(() => expect(onSteer).toHaveBeenCalledTimes(2))
  await fail()
  expect(screen.getByLabelText('Message')).toHaveValue('/steer Use the cached icons')
})
