// The one place the UI meets a connection. The UI only talks to the MousseConnection interface
// (src/connection/types.ts). Builds use the real connection; set VITE_FAKE_CONNECTION=1 to run
// against the demo data in src/ui/dev instead. There is no silent fallback to the demo.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createMousseConnection } from './connection'
import type { MousseConnection } from './connection/types'
import { accessOf } from './net/accessByPerson'
import { App } from './ui/App'
import { watchEditingFocus } from './ui/lib/editingFocus'
import { startWhatsNew } from './ui/lib/changelog'
import { startUploadKeepAlive } from './connection/uploadKeepAlive'
import type { Route } from './ui/state/router'
import type { PlusApi } from './plus/plusApi'
import type { Reports } from './reports/filedReports'

async function loadConnection(): Promise<{ connection: MousseConnection; routes?: Route[]; plus?: PlusApi; reports?: Reports }> {
  if (import.meta.env.VITE_FAKE_CONNECTION === '1') {
    const [{ createFakeConnection }, { demoRoutesFromQuery }, { fakePlusFromQuery, fakeReportsFromQuery }, { fakeAccountsFromQuery }, { createAppReports }] = await Promise.all([import('./ui/dev/fakeConnection'), import('./ui/dev/demoRoutes'), import('./ui/dev/fakePlus'), import('./ui/dev/fakeAccounts'), import('./ui/reports/reportsContext')])
    const accounts = fakeAccountsFromQuery(location.search)
    if (new URLSearchParams(location.search).has('secretShots')) (await import('./ui/lib/privateScreen')).allowScreenshotsForDemo()
    if (new URLSearchParams(location.search).has('voiceDemo')) await (await import('./ui/dev/voiceDemo')).startVoiceDemo()
    return {
      connection: createFakeConnection({ signedIn: new URLSearchParams(location.search).has('signedIn'), uploadMs: Number(new URLSearchParams(location.search).get('uploadMs')) || 0, prepareMs: Number(new URLSearchParams(location.search).get('prepareMs')) || 0, ...(Number(new URLSearchParams(location.search).get('sendMs')) ? { sendMs: Number(new URLSearchParams(location.search).get('sendMs')) } : {}), startMs: Number(new URLSearchParams(location.search).get('startMs')) || 0, ...(new URLSearchParams(location.search).has('latencyMs') ? { latencyMs: Number(new URLSearchParams(location.search).get('latencyMs')) || 0 } : {}), speakMsPerChar: Number(new URLSearchParams(location.search).get('speakMsPerChar')) || 0, ...(Number(new URLSearchParams(location.search).get('steerReadMs')) ? { steerReadMs: Number(new URLSearchParams(location.search).get('steerReadMs')) } : {}), steerWaitsFor: new URLSearchParams(location.search).get('steerWaitsFor') ?? undefined, ...(Number(new URLSearchParams(location.search).get('tickMs')) ? { tickMs: Number(new URLSearchParams(location.search).get('tickMs')) } : {}), usageDemo: new URLSearchParams(location.search).has('usageDemo'), botComputers: new URLSearchParams(location.search).has('botComputers'), manyProjects: new URLSearchParams(location.search).has('manyProjects'), manyThreads: new URLSearchParams(location.search).has('manyThreads'), workMs: Number(new URLSearchParams(location.search).get('workMs')) || 0, speechSet: new URLSearchParams(location.search).has('speechSet'), access: accessOf({ level: new URLSearchParams(location.search).get('access') })?.level, lostBotAnswers: new URLSearchParams(location.search).has('lostBotAnswers'), botSendMs: Number(new URLSearchParams(location.search).get('botSendMs')) || 0, botSendDownMs: Number(new URLSearchParams(location.search).get('botSendDownMs')) || 0, offlineAfterMs: Number(new URLSearchParams(location.search).get('offlineAfterMs')) || 0, ...(accounts ? { accounts } : {}) }),
      routes: demoRoutesFromQuery(location.search),
      plus: fakePlusFromQuery(location.search),
      reports: createAppReports(fakeReportsFromQuery(location.search).http),
    }
  }
  return { connection: await createMousseConnection() }
}

function StartupError({ message }: { message: string }) {
  return (
    <main style={{ padding: '24px', fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: '20px' }}>Mousse could not start</h1>
      <p>{message}</p>
    </main>
  )
}

// "What's new" reads the last seen version first, before anything this launch saves, to tell an update from a fresh
// install.
startWhatsNew()
// A selection in a text field keeps Android's own menu (Paste, Cut); picked message words get only the app's bar.
watchEditingFocus()
// A send with pictures or files keeps going while the app is in the background (Android: a "Sending" notification).
startUploadKeepAlive()
const root = createRoot(document.getElementById('root')!)
loadConnection().then(
  ({ connection, routes, plus, reports }) => root.render(<StrictMode><App connection={connection} initialRoutes={routes} plus={plus} reports={reports} /></StrictMode>),
  (error: unknown) => root.render(<StartupError message={error instanceof Error ? error.message : String(error)} />)
)
