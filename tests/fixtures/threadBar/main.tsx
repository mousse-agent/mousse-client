// The app on its demo data, with a computer that lets this phone mark threads read: a finished thread picked in the
// Threads tab then has all five actions, for the layout test in tests/ui/selectionBarLayout.test.ts.
import { createRoot } from 'react-dom/client'
import { App } from '../../../src/ui/App'
import { createFakeConnection, type FakeMousseConnection } from '../../../src/ui/dev/fakeConnection'

const connection = createFakeConnection({ signedIn: true, latencyMs: 0 }) as FakeMousseConnection
connection.setThreadMenuSupport('node-studio', { regenerateTitle: true, expiry: true, markSeen: true, archiveGuard: true, mute: true, hide: true })
createRoot(document.getElementById('root')!).render(<App connection={connection} />)
