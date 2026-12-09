import type { EngineConnection, EngineLabel, EngineStream } from '../../../src/net/engine/contract'
import { encodeMessage, MessageReader, type EngineMessage } from '../../../src/net/engine/frame'

/** The computer's side of one stream in tests. */
export class ServerStream {
  readonly reader = new MessageReader()
  readonly received: EngineMessage[] = []
  ended = false
  resetReason?: string
  constructor(
    readonly label: EngineLabel,
    private readonly client: FakeStream,
  ) {}
  send(header: EngineMessage['header'], parts: Uint8Array[] = []): void {
    const bytes = encodeMessage(header, parts)
    queueMicrotask(() => this.client.deliver(bytes))
  }
  /** Sends bytes as they are, a piece of a message at a time when the test splits one. */
  sendBytes(bytes: Uint8Array): void {
    queueMicrotask(() => this.client.deliver(bytes))
  }
  /** Sends `messages` as one chunk of bytes, so the phone reads them all at once. */
  sendTogether(messages: Array<{ header: EngineMessage['header']; parts?: Uint8Array[] }>): void {
    const chunks = messages.map((message) => encodeMessage(message.header, message.parts ?? []))
    const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0))
    let at = 0
    for (const chunk of chunks) {
      bytes.set(chunk, at)
      at += chunk.byteLength
    }
    queueMicrotask(() => this.client.deliver(bytes))
  }
  fin(): void {
    queueMicrotask(() => this.client.finish(undefined))
  }
  reset(reason: string): void {
    queueMicrotask(() => this.client.finish(reason))
  }
}

class FakeStream implements EngineStream {
  private readonly data = new Set<(bytes: Uint8Array) => void>()
  private readonly ends = new Set<(reason?: string) => void>()
  server!: ServerStream
  private done = false
  constructor(
    readonly label: EngineLabel,
    private readonly onServerMessage: (stream: ServerStream, message: EngineMessage) => void,
  ) {}
  write(bytes: Uint8Array): void {
    for (const message of this.server.reader.push(bytes)) {
      this.server.received.push(message)
      this.onServerMessage(this.server, message)
    }
  }
  end(): void {
    this.server.ended = true
  }
  reset(reason?: string): void {
    this.server.resetReason = reason ?? 'reset'
  }
  async ready(): Promise<void> {}
  onData(listener: (bytes: Uint8Array) => void): void {
    this.data.add(listener)
  }
  onEnd(listener: (reason?: string) => void): void {
    this.ends.add(listener)
  }
  deliver(bytes: Uint8Array): void {
    if (!this.done) for (const listener of this.data) listener(bytes)
  }
  finish(reason: string | undefined): void {
    if (this.done) return
    this.done = true
    for (const listener of this.ends) listener(reason)
  }
}

export type Handler = (stream: ServerStream, message: EngineMessage) => void

export class FakeConnection implements EngineConnection {
  readonly id = 'conn-1'
  readonly peer = 'peer-1'
  readonly opened: Array<{ label: EngineLabel; priority?: number; server: ServerStream }> = []
  private readonly closeListeners = new Set<(reason: string) => void>()
  private open_ = true
  constructor(public handler: Handler) {}
  open(label: EngineLabel, options: { priority?: number } = {}): EngineStream {
    const stream = new FakeStream(label, (server, message) => this.handler(server, message))
    stream.server = new ServerStream(label, stream)
    this.opened.push({ label, ...(options.priority === undefined ? {} : { priority: options.priority }), server: stream.server })
    return stream
  }
  onClose(listener: (reason: string) => void): void {
    this.closeListeners.add(listener)
  }
  close(reason: string): void {
    this.drop(reason)
  }
  drop(reason: string): void {
    if (!this.open_) return
    this.open_ = false
    for (const listener of this.closeListeners) listener(reason)
  }
  isOpen(): boolean {
    return this.open_
  }
}

export const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

const enc = new TextEncoder()
export function record(stream: string, seq: number, epoch = 1) {
  return {
    row: { epoch, seq, recvTs: 1000 + seq },
    parts: [
      enc.encode(JSON.stringify({ v: 1, minor: 0, id: `e${seq}`, stream, type: 't', crit: false, author: { user: 'u', node: 'n', keyEpoch: 1 }, ts: 1, body: { seq } })),
      new Uint8Array([seq]),
    ],
  }
}
