import { useState } from 'react'
import { Info } from './icons'
import { Sheet } from './Sheet'

/** What Direct QUIC means for the person, not how it works. It keeps the relay a normal, safe way to connect. */
export const DIRECT_QUIC_TEXT = 'Your phone found a direct path to your computer, with nothing in between, which is usually the fastest way to connect. When there’s no direct path, a relay passes the connection along instead. Either way it’s end-to-end encrypted, so only your phone and your computer can read it.'

/** A small ⓘ after "Direct QUIC" that opens a short sheet saying what it means. Back, Escape or a tap outside closes it. */
export function DirectQuicInfo() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="m-info-button" aria-label="About Direct QUIC" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Info size={16} />
      </button>
      <Sheet open={open} title="Direct QUIC" onClose={() => setOpen(false)}>
        <p className="m-info-sheet__text">{DIRECT_QUIC_TEXT}</p>
      </Sheet>
    </>
  )
}
