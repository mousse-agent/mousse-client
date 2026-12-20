import { describe, expect, it, vi } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { EngineMousseConnection } from '../../src/connection/engineConnection'
import { ComputerPins } from '../../src/connection/computerPins'
import { PhoneComputerIdentity } from '../../src/connection/computerIdentity'
import * as ports from '../../src/connection/computerProofPort'
import { PIPE_OP, type MousseNetPluginInterface, type PeerConnectionState } from '../../src/net/engine/contract'
import { decodePipeFrame, encodePipeFrame, type PipeFrame, type PipeSocket } from '../../src/net/engine/pipe'
import { encodeMessage, MessageReader } from '../../src/net/engine/frame'
import { computerIdOf } from '../../src/net/computerProof'

const DESK = 'a1'.repeat(32)
const DESK_ID = computerIdOf(ed25519.getPublicKey(ed25519.utils.randomSecretKey()))

class MockLoopbackSocket implements PipeSocket {
  binaryType = 'blob'
  readyState = 0
  controlOps: Array<Record<string, unknown>> = []
  resets: Array<{ streamId: number; reason: string }> = []
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  private readers = new Map<number, MessageReader>()

  send(data: Uint8Array): void {
    const frame = decodePipeFrame(data)
    if (frame.op === PIPE_OP.CONTROL) {
      this.controlOps.push(JSON.parse(frame.command))
    } else if (frame.op === PIPE_OP.OPEN_STREAM_AT) {
      this.push({ op: PIPE_OP.STREAM_OPENED, streamId: frame.streamId, ok: true, error: '' })
    } else if (frame.op === PIPE_OP.STREAM_DATA) {
      const reader = this.readers.get(frame.streamId) ?? new MessageReader()
      this.readers.set(frame.streamId, reader)
      for (const message of reader.push(frame.data)) {
        if (message.header.t === 'hello') {
          this.push({
            op: PIPE_OP.STREAM_DATA,
            streamId: frame.streamId,
            data: encodeMessage({ t: 'hello', proto: 1, name: 'AEONIX', features: [] }),
          })
        }
      }
    } else if (frame.op === PIPE_OP.STREAM_RESET) {
      this.resets.push({ streamId: frame.streamId, reason: frame.reason })
    }
  }

  close(): void {
    this.readyState = 3
    this.onclose?.({ code: 1000, reason: 'closed' })
  }

  accept(): void {
    this.readyState = 1
    this.onopen?.({})
  }

  push(frame: PipeFrame): void {
    const bytes = encodePipeFrame(frame)
    this.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) })
  }
}

function makePlugin(proofContext: MousseNetPluginInterface['proofContext']): MousseNetPluginInterface {
  return {
    start: async () => ({
      protocol: '1.6',
      minor: 6,
      bytePath: { url: 'ws://127.0.0.1:4000/bytes', token: 'ab'.repeat(32), port: 4000 },
    }),
    stop: async () => undefined,
    engineProtocol: async () => ({ protocol: '1.6', minor: 6 }),
    bytePathEndpoint: async () => ({ url: 'ws://127.0.0.1:4000/bytes', token: 'ab'.repeat(32), port: 4000 }),
    listComputers: async () => ({ revision: 1, computers: [] }),
    connectionInfo: async () => { throw new Error('unused') },
    reaches: async () => ({ reaches: [] }),
    forgetComputer: async () => undefined,
    proofContext,
    probeDirectNow: async () => undefined,
    parsePairingInput: async () => { throw new Error('unused') },
    startPairing: async () => { throw new Error('unused') },
    pairWithIp: async () => { throw new Error('unused') },
    cancelPairing: async () => undefined,
    onForeground: async () => undefined,
    onBackground: async () => undefined,
    onNetworkChange: async () => undefined,
    perfSpans: async () => ({ spans: [] }),
    addListener: async () => ({ remove: async () => undefined }),
    accountConnect: async () => undefined,
    accountDisconnect: async () => undefined,
    accountDevices: async () => ({ devices: [] }),
    accountRefresh: async () => undefined,
    accountShortId: async () => ({ shortId: 'ABC123' }),
    plusStatus: async () => ({ linked: true, url: 'https://plus.example.test' }),
  } as unknown as MousseNetPluginInterface
}

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value) },
    removeItem: (key: string) => { map.delete(key) },
  }
}

describe('candidate hello proof failure diagnostics', () => {
  it('logs the proof refusal and hello failure reason when a candidate fails probation', async () => {
    let socket!: MockLoopbackSocket
    const origWs = globalThis.WebSocket
    globalThis.WebSocket = class {
      constructor() {
        socket = new MockLoopbackSocket()
        queueMicrotask(() => socket.accept())
        return socket as unknown as WebSocket
      }
    } as unknown as typeof WebSocket

    const pins = new ComputerPins({
      read: async () => JSON.stringify({ v: 1, pins: { [DESK]: { computer: DESK_ID, enrollment: 'old-enrollment' } } }),
      write: async () => undefined,
    })
    await pins.load()

    let key: string | null = null
    let record: string | null = null
    const identity = new PhoneComputerIdentity(
      {
        readKey: async () => key,
        writeKey: async (v) => { key = v },
        readRecord: async () => record,
        writeRecord: async (v) => { record = v },
      },
      { hasPairings: async () => false },
    )
    const idSpy = vi.spyOn(ports, 'appComputerIdentity').mockReturnValue({ identity, pins })
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    const plugin = makePlugin(async () => {
      throw Object.assign(new Error('NotFound'), { code: 'NotFound' })
    })
    const conn = new EngineMousseConnection({
      plugin,
      openSessionLink: async () => { throw new Error('unused') },
      deviceName: 'Phone',
      accountStorage: memoryStorage(),
      threadCache: null,
      botChatCache: null,
    })

    try {
      await conn.start()
      await conn.accounts.connect(DESK, 'AEONIX')
      await vi.waitFor(() => expect(socket?.readyState).toBe(1))

      const peer: PeerConnectionState = {
        identity: DESK,
        name: 'AEONIX',
        generation: '1',
        state: 'connected',
        reason: null,
        path: 'relay',
        routes: [],
        appReady: false,
        deadline: null,
        candidate: '2',
        companion: null,
      }
      socket.push({ op: PIPE_OP.PEER_SNAPSHOT, snapshot: { revision: 1, computers: [peer] } })

      await vi.waitFor(() => {
        expect(socket.resets).toContainEqual({ streamId: 1, reason: 'proof_refused' })
      })
      expect(socket.controlOps.some((op) => op.op === 'ready' && op.generation === '2')).toBe(false)
      expect(socket.controlOps).toContainEqual({
        op: 'reject',
        identity: DESK,
        generation: '2',
        reason: 'peer_key_mismatch (proof_required)',
      })
      expect(infoSpy).toHaveBeenCalledWith(`[mousse] computer proof refused (proof_required) for ${DESK.slice(0, 12)}…`)
      expect(warnSpy).toHaveBeenCalledWith(`[mousse] candidate hello failed for ${DESK.slice(0, 12)}… gen=2: peer_key_mismatch (proof_required)`)

      await expect(conn.openComputer(DESK)).rejects.toMatchObject({
        code: 'peer_key_mismatch',
        message: 'The computer did not prove its computer id.',
        details: { reason: 'proof_required' },
      })
    } finally {
      idSpy.mockRestore()
      infoSpy.mockRestore()
      warnSpy.mockRestore()
      globalThis.WebSocket = origWs
      await conn.stop()
    }
  })
})
