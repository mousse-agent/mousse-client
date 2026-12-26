// The one-row composer alone, with a draft in it, as a thread, bot chat or Group channel shows it at the foot of the
// screen, for the layout test in tests/ui/composerRowLayout.test.ts. `?attach` adds attach, as a bot chat has; without
// it the row is a Group channel's.
import { createRoot } from 'react-dom/client'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import { Composer } from '../../../src/ui/components/Composer'

const attach = new URLSearchParams(location.search).has('attach')
const draft = 'Can you check why the release build fails on the signing step again'

createRoot(document.getElementById('root')!).render(
  <div className="m-app">
    <div className="m-thread__composer">
      <Composer active={false} placeholder="Message" initialText={draft} onSend={() => true} onStop={() => undefined} oneRow {...(attach ? { files: { max: 10 } } : {})} />
    </div>
  </div>,
)
