// Settings › About: the version, what changed in each, the reports sent from this phone, and what is rarely needed.
import { useEffect, useState } from 'react'
import { isEngineConnection } from '../../connection/createEngineConnection'
import { LIVE_FACES } from '../bots/face/liveFaces'
import { AlertTriangle, Bot, Clock, CircleGauge } from '../components/icons'
import { PlusAddressField } from '../components/PlusAddressField'
import { MousseLogo } from '../components/primitives'
import { useConnection } from '../hooks/connection'
import { usePlus } from '../hooks/plus'
import { BUNDLED_CHANGELOG } from '../lib/changelog'
import { useRouter } from '../state/router'
import { Fold, Group, Row, SettingsPage, Tile } from './parts'
import '../theme/plus.css'

export function AboutPage() {
  const connection = useConnection()
  const router = useRouter()
  const plus = usePlus()
  const engine = isEngineConnection(connection)
  const [protocol, setProtocol] = useState<string>()
  useEffect(() => {
    if (!engine) return undefined
    let live = true
    connection.engineProtocol().then((answer) => { if (live) setProtocol(answer.protocol) }, () => undefined)
    return () => { live = false }
  }, [connection, engine])
  const address = !!plus.api && !!plus.status
  return (
    <SettingsPage title="About">
      <div className="s-app">
        <MousseLogo size={64} />
        <span className="s-app__name">Mousse</span>
        <span className="s-pill">{__APP_VERSION__}</span>
      </div>
      <Group label="About">
        {BUNDLED_CHANGELOG.length > 0 && <Row lead={<Tile icon={Clock} hue={5} />} name="Changelog" onClick={() => router.push({ name: 'changelog' })} />}
        <Row lead={<Tile icon={AlertTriangle} hue={4} />} name="Your reports" onClick={() => router.push({ name: 'reports' })} />
      </Group>
      {(protocol || address || LIVE_FACES) && (
        <Fold label="Advanced">
          {protocol && <Row lead={<Tile icon={CircleGauge} hue={2} />} name="Networking engine" value={<span className="s-mono">mousse-net {protocol}</span>} />}
          {address && <div className="s-field"><PlusAddressField hint="For testing. Leave empty to use Mousse ID. Counts from the next sign-in." /></div>}
          {LIVE_FACES && <FaceDiagnostics />}
        </Fold>
      )}
    </SettingsPage>
  )
}

/** What the 3D bot faces are doing on this phone, and why, in a screenshot-ready form. */
function FaceDiagnostics() {
  // The renderer's code loads with the row, never with the page itself (it is in a chunk of its own).
  const [text, setText] = useState('Reading…')
  useEffect(() => {
    let live = true
    let stop: (() => void) | undefined
    void import('../bots/face/faceDiagnosticsText').then((module) => {
      if (!live) return
      const update = () => setText(module.currentFaceDiagnosticsLines().join('\n'))
      update()
      stop = module.subscribeFaceDiagnosticsLines(update)
    })
    return () => { live = false; stop?.() }
  }, [])
  return <Row lead={<Tile icon={Bot} hue={6} />} name="Bot faces" below={<p className="s-diagnostics">{text}</p>} />
}
