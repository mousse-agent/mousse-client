import { useEffect, useId, useState } from 'react'
import logoOutlineSvg from '../assets/mousse_logo_icon_outline.svg?raw'
import { useMotionScale } from '../bots/motion'
import { markFill, welcomeLine } from '../lib/composerText'

// The outline logo split into parts, as the desktop's EmptyThreadLogo reads them from the same asset. In file order:
// stem, swirl, glass (rim and bowl), inner bowl, front of the rim, left eye, right eye.
const PART_OF = ['stem', 'swirl', 'glass', 'inner', 'rim', 'eye', 'eye'] as const
const PATHS = [...logoOutlineSvg.matchAll(/<path d="([^"]+)"[^>]*stroke-width="(\d+)"/g)].map((match, index) => ({
  d: match[1]!,
  width: Number(match[2]),
  part: PART_OF[index] ?? 'glass',
}))
const INNER_BOWL = PATHS.find((path) => path.part === 'inner')?.d ?? ''
const GLASS = PATHS.filter((path) => path.part !== 'swirl')
const SWIRL = PATHS.filter((path) => path.part === 'swirl')
// The liquid: a wavy surface (period 64) from x -128 to 832, with the body hanging below it.
const SURFACE = `M-128 0${' q16 -7 32 0 t32 0'.repeat(15)}`
const BODY = `${SURFACE} V420 H-128 Z`
/** How long the outline takes to draw itself; the fill and the swirl's sway wait for it. */
const DRAW_MS = 650

/**
 * A thread before its first message, as the desktop's empty thread (EmptyThreadLogo): the Mousse mark draws itself
 * in, then fills with accent liquid with a moving surface as the draft grows, while its swirl sways. Only transform,
 * opacity and the draw-in's dash offset animate; with reduced motion it is still, a level without a wave. Under it,
 * the desktop's welcome line for the time of day (one per thread, picked for the hour it was opened in).
 */
export function ThreadWelcome({ seed, draftLength }: { seed: string; draftLength: number }) {
  const [line] = useState(() => welcomeLine(new Date().getHours(), seed))
  const still = useMotionScale() === 0
  const [drawn, setDrawn] = useState(still)
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  useEffect(() => {
    if (drawn) return undefined
    if (still) { setDrawn(true); return undefined }
    const timer = window.setTimeout(() => setDrawn(true), DRAW_MS)
    return () => window.clearTimeout(timer)
  }, [drawn, still])
  const fill = Math.round(markFill(draftLength) * 100) / 100
  return (
    <>
      <div className="m-new-thread__logo m-welcome-mark" role="img" aria-label="Mousse" data-drawn={drawn || undefined} style={{ ['--mark-fill' as string]: fill }}>
        <svg className="m-welcome-mark__art" viewBox="0 0 514 514" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <defs>
            <clipPath id={`${id}-bowl`}><path d={INNER_BOWL} /></clipPath>
          </defs>
          <g clipPath={`url(#${id}-bowl)`} stroke="none">
            <g className="m-welcome-mark__liquid" data-filled={fill > 0 || undefined}>
              <g className="m-welcome-mark__wave">
                <path className="m-welcome-mark__body" d={BODY} />
                <path className="m-welcome-mark__surface" d={SURFACE} />
              </g>
            </g>
          </g>
          {GLASS.map((path, index) => <path key={index} d={path.d} className={`m-welcome-mark__path m-welcome-mark__${path.part}`} strokeWidth={path.width} pathLength={1} />)}
        </svg>
        {/* The swirl is its own layer, so its sway moves a finished picture and the glass never repaints. */}
        <div className="m-welcome-mark__swirl">
          <svg className="m-welcome-mark__art" viewBox="0 0 514 514" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {SWIRL.map((path, index) => <path key={index} d={path.d} className="m-welcome-mark__path m-welcome-mark__swirl-path" strokeWidth={path.width} pathLength={1} />)}
          </svg>
        </div>
      </div>
      <h2 className="m-new-thread__title">{line}</h2>
    </>
  )
}
