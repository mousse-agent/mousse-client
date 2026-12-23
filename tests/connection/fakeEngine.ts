import { vi } from 'vitest'
import { PIPE_OP, PIPE_CONN_STATE, PIPE_PATH_KIND, type EngineNotice, type PeerConnectionState } from '../../src/net/engine/contract'
import { encodeMessage, MessageReader } from '../../src/net/engine/frame'
import { decodePipeFrame, encodePipeFrame, type PipeFrame, type PipeSocket } from '../../src/net/engine/pipe'

export function peer(identity: string, more: Partial<PeerConnectionState> = {}): PeerConnectionState {
  return {
    identity, name: identity, generation: '1', state: 'connected', paired: true, account: false, reason: null, path: 'relay', routes: [], appReady: true,
    deadline: null, candidate: null, companion: null, ...more,
  }
}

/**
 * The native engine's end of the local pipe, in place of the webview's WebSocket: every socket the app opens reaches it.
 * It lists `peers` to a socket that asks, after `listAfterMs`. Each computer takes one hello at a time on a connection
 * and refuses another while it answers one (`helloMs`), as the desktop's `HelloGate` does.
 */
export function fakeEngine(peers: PeerConnectionState[], { listAfterMs = 0, helloMs = 0 } = {}) {
  let revision = 0
  const sockets = new Set<Socket>()
  const hellos: Array<{ peer: string; refused: boolean }> = []
  const answering = new Set<string>()
  const commands: Array<{ op: string; [key: string]: unknown }> = []
  let notices: EngineNotice[] = []

  class Socket implements PipeSocket {
    binaryType = 'blob'
    readyState = 0
    onopen: PipeSocket['onopen'] = null
    onmessage: PipeSocket['onmessage'] = null
    onclose: PipeSocket['onclose'] = null
    onerror: PipeSocket['onerror'] = null
    watches = false
    private readonly streams = new Map<number, { peer: string; label: string; reader: MessageReader }>()
    constructor(readonly url: string) {
      sockets.add(this)
      queueMicrotask(() => {
        if (this.readyState !== 0) return
        this.readyState = 1
        this.onopen?.({})
        // A socket that does not ask for the list hears of each connection on its own.
        for (const p of this.watches ? [] : peers)
          if (p.generation) this.push({ op: PIPE_OP.CONN_STATE, peer: p.identity, connId: p.generation, state: PIPE_CONN_STATE.CONNECTED, path: PIPE_PATH_KIND.RELAY })
      })
    }
    close(): void {
      if (this.readyState === 3) return
      this.readyState = 3
      sockets.delete(this)
      this.onclose?.({ code: 1000, reason: 'closed' })
    }
    push(frame: PipeFrame): void {
      if (this.readyState === 1) this.onmessage?.({ data: encodePipeFrame(frame) })
    }
    list(): void {
      this.push({ op: PIPE_OP.PEER_SNAPSHOT, snapshot: { revision: ++revision, computers: peers, notices } })
    }
    send(data: Uint8Array): void {
      const frame = decodePipeFrame(data)
      if (frame.op === PIPE_OP.WATCH_PEERS) {
        this.watches = true
        if (listAfterMs) setTimeout(() => this.list(), listAfterMs)
        else queueMicrotask(() => this.list())
      } else if (frame.op === PIPE_OP.CONTROL) {
        // The account's devices: none are known.
        const command = JSON.parse(frame.command) as { op: string; request: number; id?: string }
        const { op, request } = command
        commands.push(command)
        if (op === 'notice_seen') {
          notices = notices.filter((notice) => notice.id !== command.id)
          for (const socket of sockets) if (socket.watches) socket.list()
        }
        if (op === 'descriptors') this.push({ op: PIPE_OP.CONTROL_RESULT, request, ok: true, data: new TextEncoder().encode('[]') })
      } else if (frame.op === PIPE_OP.OPEN_STREAM || frame.op === PIPE_OP.OPEN_STREAM_AT) {
        this.streams.set(frame.streamId, { peer: frame.peer, label: frame.label, reader: new MessageReader() })
        this.push({ op: PIPE_OP.STREAM_OPENED, streamId: frame.streamId, ok: true, error: '' })
      } else if (frame.op === PIPE_OP.STREAM_DATA) {
        const stream = this.streams.get(frame.streamId)
        if (stream?.label !== 'mousse.hello') return
        for (const { header } of stream.reader.push(frame.data)) if (header.t === 'hello') this.hello(frame.streamId, stream.peer)
      }
    }
    private hello(streamId: number, computer: string): void {
      const answer = (header: { t: string; [key: string]: unknown }) =>
        this.push({ op: PIPE_OP.STREAM_DATA, streamId, data: encodeMessage(header) })
      const refused = answering.has(computer)
      hellos.push({ peer: computer, refused })
      if (refused) return answer({ t: 'error', error: { code: 'forbidden' } })
      answering.add(computer)
      setTimeout(() => {
        answering.delete(computer)
        answer({ t: 'hello', name: computer, features: [] })
      }, helloMs)
    }
  }

  vi.stubGlobal('WebSocket', Socket)
  return {
    hellos,
    /** What the app asked of the engine, in order. */
    commands,
    /** The engine has these to tell the person. */
    tell(next: EngineNotice[]): void {
      notices = next
      for (const socket of sockets) if (socket.watches) socket.list()
    },
    /** Tells every socket that asked for it the list again, changed. */
    list(next: PeerConnectionState[]): void {
      peers = next
      for (const socket of sockets) if (socket.watches) socket.list()
    },
    /** Closes the pipe from the engine's side; the next one hears of `next`. */
    drop(next: PeerConnectionState[] = peers): void {
      peers = next
      for (const socket of [...sockets]) socket.close()
    },
  }
}
