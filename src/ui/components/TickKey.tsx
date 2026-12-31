import './tickKey.css'

/**
 * The desktop's on/off mark (mousse/src/renderer/ui/Tick.tsx), a step larger for touch: a small key whose dash folds
 * into a tick as it is pressed down and lights up. Only the look: what holds it (a whole row, say) is the switch.
 */
export function TickKey({ on }: { on: boolean }) {
  return (
    <span className="m-key" data-on={on || undefined} aria-hidden="true">
      <span className="m-key__cap">
        <svg viewBox="0 0 21 15"><path d={on ? 'M1.5 7.5L7.5 13.5L19.5 1.5' : 'M1.5 7.5L7.5 7.5L19.5 7.5'} /></svg>
      </span>
    </span>
  )
}
