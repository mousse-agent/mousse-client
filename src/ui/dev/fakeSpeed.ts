// Dev only: the Connection and speed screen over made-up data, so the demo build can show it (no engine runs there).
// The relay addresses use the documentation ranges (203.0.113.0/24, 2001:db8::/32); they belong to no one.
import type { SpeedEngine } from '../screens/ConnectionSpeedScreen'

export function fakeSpeedEngine(): SpeedEngine {
  const started = Date.now() - 4 * 60_000
  return {
    connectionInfo: async (identity) => ({
      identity,
      kind: 'connected',
      path: 'relay',
      connectMs: 182,
      directFailed: false,
      changedAtMs: started,
      change: 'connected',
      directProblem: 'not found on this network.',
    }),
    reaches: async () => [
      { kind: 'relay', host: '203.0.113.5:443', last: true },
      { kind: 'relay', host: 'relay-eu1.mousse.work:443', last: false },
      { kind: 'network', host: '192.168.1.20:47100', last: false },
    ],
    perfSpans: async () => ({
      engine: [
        { name: 'connect', subject: 'studio', startedAtMs: started, marks: [{ label: 'hello', elapsedMs: 182 }], calls: 1, bytesIn: 2048, bytesOut: 512, notes: ['relay 203.0.113.5:443'] },
        { name: 'direct', subject: 'studio', startedAtMs: started + 2000, marks: [{ label: 'probe', elapsedMs: 900 }], calls: 1, bytesIn: 0, bytesOut: 0, notes: ['no answer'] },
      ],
      js: [],
    }),
    probeDirectNow: async () => undefined,
    forgetComputer: async () => undefined,
  }
}
