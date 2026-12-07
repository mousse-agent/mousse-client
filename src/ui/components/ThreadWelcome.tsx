import { useState } from 'react'
import logoOutlineSvg from '../assets/mousse_logo_icon_outline.svg?raw'
import { markFill, welcomeLine } from '../lib/composerText'

/**
 * A thread before its first message, as the desktop's: the Mousse mark, which fills from the bottom as the draft grows,
 * and the desktop's welcome line for the time of day (one per thread, picked for the hour it was opened in). The
 * composer below already has the thread's model, effort and permission, so the thread can be set up before sending.
 */
export function ThreadWelcome({ seed, draftLength }: { seed: string; draftLength: number }) {
  const [line] = useState(() => welcomeLine(new Date().getHours(), seed))
  const fill = markFill(draftLength)
  return (
    <>
      <div className="m-new-thread__logo m-welcome-mark" role="img" aria-label="Mousse" style={{ ['--mark-fill' as string]: fill }}>
        <div aria-hidden="true" dangerouslySetInnerHTML={{ __html: logoOutlineSvg }} />
        <div className="m-welcome-mark__fill" aria-hidden="true" dangerouslySetInnerHTML={{ __html: logoOutlineSvg }} />
      </div>
      <h2 className="m-new-thread__title">{line}</h2>
    </>
  )
}
