// The bar above the message box with a bot chat's worst pile in it, over a real message box, for the layout test in
// tests/ui/boxBarLayout.test.ts. `?light` for the light theme; `?toast` for a reaction's toast; `?failed` for a long
// error in front; `?held` for what the bots hold alone; `?pinned` for a long error of a bot that Show leads to; `?work`
// for background work alone, and `?work&pill=12` with a bot's checklist pill of 12 beside Go to latest.
import { useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import '../../../src/ui/theme/timeline.css'
import '../../../src/ui/bots/bots.css'
import { BOX_RANK, BoxAction, BoxBar, BoxRow, failedItem, linkItem, type BoxBarItem } from '../../../src/ui/components/BoxBar'
import { backgroundItem } from '../../../src/ui/components/BackgroundWork'
import { Composer } from '../../../src/ui/components/Composer'
import { CircleHelp, Pause, Stop, VolumeHigh } from '../../../src/ui/components/icons'
import { JumpToLatest } from '../../../src/ui/components/JumpToLatest'
import { BotTasksButton } from '../../../src/ui/bots/BotTasksSheet'
import { setBotChecklistHidden } from '../../../src/ui/bots/botChecklistSetting'
import { BotChainHoldNotice } from '../../../src/ui/bots/BotChainHoldNotice'
import { ToastHost, useToastFloor } from '../../../src/ui/toast/ToastHost'
import { showToast } from '../../../src/ui/toast/toastStore'
import type { BackgroundJob } from '../../../src/connection/backgroundWork'

const query = new URLSearchParams(location.search)
if (query.has('light')) document.documentElement.dataset.theme = 'light'

setBotChecklistHidden('b', false)

const now = Date.now()
const jobs = ['Check the nightly build and write down what broke', 'npm test', 'Deploy log'].map((title, index): BackgroundJob => ({ key: title, kind: 'command', title, working: true, since: now - 60_000 * (index + 1) } as BackgroundJob))
const long = 'Which of the two flats near the station should I book the viewing for on Saturday morning, the bright one or the quiet one?'
const held: BoxBarItem = { key: 'held', rank: BOX_RANK.held, row: <BotChainHoldNotice botName="Juno" hold={{ holdId: 'h', held: 6, to: ['Ada', 'Fin', 'Pip'], wakes: 2 }} onAnswer={async () => undefined} /> }
const pinned: BoxBarItem = { key: 'pinned', rank: BOX_RANK.asks, row: <BoxRow label="Waiting on you" tone="danger" icon={<CircleHelp size={16} />} title={`The model did not answer. ${long} ${long}`} onOpen={() => undefined} go="Show" /> }
const working = backgroundItem({ jobs, threadId: 't', onOpen: () => { document.title = 'opened' } })
const items: (BoxBarItem | undefined)[] = query.has('work') ? [working] : query.has('held') ? [held] : query.has('pinned') ? [pinned] : [
  query.has('failed') ? failedItem('error', 'Your message did not send, because the computer it goes to is offline right now. It stays in the box, so you can send it again.', () => undefined) : undefined,
  { key: 'held', rank: BOX_RANK.held, row: <BotChainHoldNotice botName="Juno" hold={{ holdId: 'h', held: 4, to: ['Pip'], wakes: 1 }} onAnswer={async () => undefined} /> },
  { key: 'question', rank: BOX_RANK.asks, row: <BoxRow label="Waiting for you" icon={<CircleHelp size={16} />} title={long} onOpen={() => undefined}><BoxAction onClick={() => undefined}>The bright one, by the park</BoxAction></BoxRow> },
  linkItem(true, 'This chat stopped updating.', () => undefined),
  {
    key: 'reading', rank: BOX_RANK.reading,
    row: (
      <BoxRow label="Read aloud" icon={<VolumeHigh size={16} />} title="Reading aloud" detail={long}>
        <BoxAction label="Pause reading" onClick={() => undefined}><Pause size={18} /></BoxAction>
        <BoxAction label="Stop reading" onClick={() => undefined}><Stop size={16} /></BoxAction>
      </BoxRow>
    ),
  },
  working,
]

function Page() {
  const dock = useRef<HTMLDivElement>(null)
  useToastFloor(dock)
  useEffect(() => { if (query.has('toast')) showToast({ message: 'Reacted ❤️', action: { label: 'Undo', run: () => undefined }, durationMs: 60_000 }) }, [])
  return (
    <div className="m-app">
      <div className="m-thread">
        <div className="m-thread__scroll" id="chat"><p>Words of the conversation.</p></div>
        <div ref={dock} className="m-thread__composer">
          {query.has('pill') && <BotTasksButton botId="b" tasks={Array.from({ length: Number(query.get('pill')) }, (_, id) => ({ id: `${id}`, text: 'Do it', status: 'pending' }))} onOpen={() => undefined} />}
          <JumpToLatest shown onClick={() => undefined} />
          <BoxBar items={items} />
          <Composer active={false} placeholder="Message" onSend={() => true} onStop={() => undefined} oneRow />
        </div>
      </div>
      <ToastHost />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Page />)
