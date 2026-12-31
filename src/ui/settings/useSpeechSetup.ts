import { useEffect, useSyncExternalStore } from 'react'
import type { ComputerView } from '../../connection/computerStore'
import { useComputer } from '../hooks/connection'
import { speechSetupOf, type SpeechSetup, type SpeechSetupView } from './speechSetup'

const NOTHING: SpeechSetupView = { downloads: new Map() }
const nothing = () => NOTHING
const never = () => () => undefined

/**
 * What the computer listens and speaks with, and the way to change it (`setup`, absent until it was reached once). Read
 * when a page opens and again when the link comes back; the last answer stays on screen meanwhile.
 */
export function useSpeechSetup(nodeId: string): { view: SpeechSetupView; setup?: SpeechSetup; link: ComputerView; retry(): void } {
  const { store, ...link } = useComputer(nodeId)
  const speech = store.speech()
  const setup = speech && speechSetupOf(speech)
  const open = link.link === 'open'
  useEffect(() => { if (setup && open) void setup.read() }, [setup, open])
  const view = useSyncExternalStore(setup?.subscribe ?? never, setup?.get ?? nothing)
  return { view, ...(setup ? { setup } : {}), link, retry: () => store.retry() }
}
