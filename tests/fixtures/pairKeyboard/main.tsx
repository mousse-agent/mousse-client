// The pairing screen alone, as the app shows it, for the layout test in tests/ui/pairKeyboardLayout.test.ts: the
// app's styles and its live visible-area hook, with a connection that never pairs.
import { createRoot } from 'react-dom/client'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import { useVisualViewport } from '../../../src/ui/hooks/useVisualViewport'
import { PairComputerScreen } from '../../../src/ui/screens/PairComputerScreen'
import type { EngineMousseConnection } from '../../../src/connection/engineConnection'

const connection = {
  engineProtocol: async () => ({ major: 1, minor: 99 }),
  onPairingUpdate: () => () => undefined,
  // A link with `code` in it asks for the 6-digit code; anything else is not a pairing link.
  parsePairingInput: async (raw: string) => (raw.includes('code') ? { kind: 'link', requiresCode: true } : { kind: 'invalid', requiresCode: false }),
  startPairing: async () => ({ attemptId: 'a1' }),
  pairWithIp: async () => ({ attemptId: 'a1' }),
  cancelPairing: async () => undefined,
} as unknown as EngineMousseConnection

function Screen() {
  useVisualViewport()
  return <div className="m-app"><PairComputerScreen connection={connection} canScan={false} groupsEntry={<button type="button" className="m-button m-button--block">Open Groups</button>} /></div>
}

createRoot(document.getElementById('root')!).render(<Screen />)
