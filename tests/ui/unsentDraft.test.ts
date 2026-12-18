// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { holdUnsent, loadDraft, recoverUnsent, releaseUnsent, saveDraft } from '../../src/ui/lib/composerPrefs'

const KEY = 'node.t1'
/** Words a force-killed app process was still sending. */
const heldByEarlierProcess = (text: string) =>
  localStorage.setItem(`mousse.composer.unsent.${KEY}`, JSON.stringify([{ key: 'k-old', text, process: 'killed-process' }]))

afterEach(() => localStorage.clear())

describe('words cut off by a force-kill', () => {
  it('come back to the draft before newer typing, once, and are never sent by themselves', () => {
    heldByEarlierProcess('Deploy the fix')
    saveDraft(KEY, 'and tell me when done')
    expect(recoverUnsent(KEY)).toBe('Deploy the fix\n\nand tell me when done')
    expect(loadDraft(KEY)).toBe('Deploy the fix\n\nand tell me when done')
    // Recovered once: opening the thread again does not add them twice.
    expect(recoverUnsent(KEY)).toBe('Deploy the fix\n\nand tell me when done')
  })

  it('leave a send of this app process alone, so its own quiet reconnect still recovers it', () => {
    holdUnsent(KEY, 'k1', 'Still on its way')
    expect(recoverUnsent(KEY)).toBe('')
    releaseUnsent(KEY, 'k1')
    expect(localStorage.getItem(`mousse.composer.unsent.${KEY}`)).toBeNull()
  })
})
