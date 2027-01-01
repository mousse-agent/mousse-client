// The live line under a new thread's first message on the New thread screen, while the computer makes the thread: it
// looks like the line the thread's running turn shows (Timeline.tsx `TurnProgressRow`), which takes over once the
// thread opens and says what the computer's setup does, so nothing jumps.
import type { TurnSetupStep } from '../../connection/types'
import { startingLabel } from './format'
import { ThinkingIcon } from './icons'
import { Shimmer } from './ToolCards'

export function StartingLine({ setup }: { setup?: TurnSetupStep | undefined }) {
  return (
    <div className="m-tl-live" data-testid="thread-starting">
      <div className="m-tl-live__lines">
        <div className="m-tl-live__text">
          <div className="m-tl-progress-line" role="status" data-kind="starting">
            <span className="m-tl-icon"><ThinkingIcon size={18} active /></span>
            <Shimmer active words={startingLabel(setup)} className="m-tl-progress-line__label" />
          </div>
        </div>
      </div>
    </div>
  )
}
