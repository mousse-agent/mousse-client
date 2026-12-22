import { describe, expect, it } from 'vitest'
import { isMousseRelayHost, reachText, redactConnectionDiagnostics, withoutRelayAddresses } from '../../src/net/relayNames'
import type { EngineReach } from '../../src/net/engine/contract'

const relay = (host: string): EngineReach => ({ kind: 'relay', host, last: false })

describe('relay names', () => {
  it('knows a hosted relay by its mousse.work name, with or without a port', () => {
    expect(isMousseRelayHost('relay-eu1.mousse.work:443')).toBe(true)
    expect(isMousseRelayHost('RELAY.Mousse.Work.')).toBe(true)
    expect(isMousseRelayHost('mousse.work:443')).toBe(true)
    expect(isMousseRelayHost('notmousse.work:443')).toBe(false)
    expect(isMousseRelayHost('mousse.work.evil.example:443')).toBe(false)
    expect(isMousseRelayHost('203.0.113.5:443')).toBe(false)
    expect(isMousseRelayHost('[2001:db8::5]:443')).toBe(false)
  })

  it('shows a relay only by name, and a direct or tunnel address as it is', () => {
    expect(reachText(relay('relay-eu1.mousse.work:443'))).toBe('Mousse relay')
    expect(reachText(relay('203.0.113.5:443'))).toBe('Address hidden')
    expect(reachText({ kind: 'network', host: '192.168.1.20:47100', last: true })).toBe('192.168.1.20:47100')
    expect(reachText({ kind: 'tunnel', host: 'studio.example.net', last: false })).toBe('studio.example.net')
  })

  it('shows the owner\u2019s own relay by its address, and never a relay without the mark', () => {
    expect(reachText({ kind: 'relay', host: '198.51.100.7:8443', last: true, own: true })).toBe('198.51.100.7:8443')
    // A hosted relay addressed by IP looks like anyone's relay: without the mark it stays hidden.
    expect(reachText(relay('203.0.113.5:443'))).toBe('Address hidden')
    expect(reachText({ kind: 'relay', host: '203.0.113.5:443', last: false, own: false })).toBe('Address hidden')
    // A hosted name stays Mousse relay even if marked.
    expect(reachText({ kind: 'relay', host: 'relay-eu1.mousse.work:443', last: false, own: true })).toBe('Mousse relay')
  })

  it('keeps the owner\u2019s relay address in text, and still takes out every other relay address', () => {
    const reaches: EngineReach[] = [
      { kind: 'relay', host: '198.51.100.7:8443', last: true, own: true },
      relay('203.0.113.5:443'),
      { kind: 'relay', host: 'relay-eu1.mousse.work:443', last: false, own: true },
    ]
    expect(withoutRelayAddresses('own 198.51.100.7:8443, hosted 203.0.113.5:443 and relay-eu1.mousse.work:443', reaches))
      .toBe('own 198.51.100.7:8443, hosted relay and Mousse relay')
    // A relay without the mark on the same host hides it, whatever the port.
    const shared: EngineReach[] = [{ kind: 'relay', host: '198.51.100.7:8443', last: false, own: true }, relay('198.51.100.7:443')]
    expect(withoutRelayAddresses('198.51.100.7:8443 and 198.51.100.7:443', shared)).toBe('relay and relay')
  })

  it('takes every form of a relay address out of text, and leaves other addresses alone', () => {
    const reaches = [relay('203.0.113.5:443'), relay('[2001:db8::5]:8443'), relay('relay-eu1.mousse.work:443'), { kind: 'network' as const, host: '192.168.1.20:47100', last: true }]
    const text = [
      'relay failed at 203.0.113.5:443, then 203.0.113.5 again',
      'v6 [2001:db8::5]:8443 and 2001:db8::5',
      'hosted relay-eu1.mousse.work:443 / RELAY-EU1.MOUSSE.WORK',
      'another port 203.0.113.5:4430, neighbours 203.0.113.50:443 and 1203.0.113.5 stay',
      'lan 192.168.1.20:47100 stays',
    ].join('\n')
    const out = withoutRelayAddresses(text, reaches)
    expect(out).toBe([
      'relay failed at relay, then relay again',
      'v6 relay and relay',
      'hosted Mousse relay / Mousse relay',
      'another port relay, neighbours 203.0.113.50:443 and 1203.0.113.5 stay',
      'lan 192.168.1.20:47100 stays',
    ].join('\n'))
  })

  it('takes out a relay name written with its trailing dot', () => {
    const reaches = [relay('relay-eu1.mousse.work:443'), relay('relay.example.net.:8443')]
    expect(withoutRelayAddresses('dial relay-eu1.mousse.work.:443 then relay.example.net:8443 and relay.example.net.', reaches))
      .toBe('dial Mousse relay then relay and relay')
  })

  it('leaves a longer IPv6 address that starts like the relay alone', () => {
    const reaches = [relay('[2001:db8::5]:443'), { kind: 'network' as const, host: '[2001:db8::5:6]:47100', last: false }]
    expect(withoutRelayAddresses('relay [2001:db8::5]:443 and 2001:db8::5; direct [2001:db8::5:6]:47100 and 2001:db8::5:6', reaches))
      .toBe('relay relay and relay; direct [2001:db8::5:6]:47100 and 2001:db8::5:6')
  })

  it('hides addresses in diagnostics, but never the time of day', () => {
    expect(redactConnectionDiagnostics('Since 8:02:44 PM, connected; 20:02:44 via 2001:db8::5, [::1]:443 and 203.0.113.5:443', []))
      .toBe('Since 8:02:44 PM, connected; 20:02:44 via Address hidden, Address hidden and Address hidden')
  })
})
