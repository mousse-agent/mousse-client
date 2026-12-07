// One message on an engine stream: `u32 BE header length | JSON header | binary parts`. The header lists the byte
// length of each part in `parts`, so a reader knows where the message ends. Matches desktop
// `src/mms/netEngine/session/frame.ts` and mousse-mobile `core/src/app_session.rs`.
import { NetError } from '../errors'

/** The largest message either side sends (64 KiB, as on v1). */
export const MAX_MESSAGE_BYTES = 64 * 1024

export interface EngineMessage {
  header: { t: string; [key: string]: unknown }
  parts: Uint8Array[]
}

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

export function encodeMessage(
  header: EngineMessage['header'],
  parts: readonly Uint8Array[] = [],
  maxBytes = MAX_MESSAGE_BYTES,
): Uint8Array {
  if ('parts' in header) throw new NetError('bad_request', 'The header names its parts itself.')
  const json = encoder.encode(JSON.stringify(parts.length ? { ...header, parts: parts.map((part) => part.byteLength) } : header))
  const total = 4 + json.byteLength + parts.reduce((sum, part) => sum + part.byteLength, 0)
  if (total > maxBytes) throw new NetError('too_large')
  const out = new Uint8Array(total)
  new DataView(out.buffer).setUint32(0, json.byteLength, false)
  out.set(json, 4)
  let at = 4 + json.byteLength
  for (const part of parts) {
    out.set(part, at)
    at += part.byteLength
  }
  return out
}

/** Splits a byte stream into messages; bytes may arrive in any chunking. */
export class MessageReader {
  private buffered = new Uint8Array(0)
  constructor(private readonly maxBytes = MAX_MESSAGE_BYTES) {}

  push(bytes: Uint8Array): EngineMessage[] {
    if (this.buffered.length) {
      const joined = new Uint8Array(this.buffered.length + bytes.length)
      joined.set(this.buffered)
      joined.set(bytes, this.buffered.length)
      this.buffered = joined
    } else this.buffered = bytes.slice()
    const out: EngineMessage[] = []
    for (;;) {
      const buf = this.buffered
      if (buf.length < 4) return out
      const headerBytes = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(0, false)
      if (headerBytes > this.maxBytes - 4) throw new NetError('too_large')
      if (buf.length < 4 + headerBytes) return out
      let header: EngineMessage['header'] & { parts?: unknown }
      try {
        header = JSON.parse(decoder.decode(buf.subarray(4, 4 + headerBytes)))
      } catch {
        throw new NetError('bad_request', 'Unreadable message header.')
      }
      if (!header || typeof header !== 'object' || typeof header.t !== 'string')
        throw new NetError('bad_request', 'Unreadable message header.')
      const sizes = header.parts === undefined ? [] : header.parts
      if (!Array.isArray(sizes) || sizes.some((size) => !Number.isSafeInteger(size) || (size as number) < 0))
        throw new NetError('bad_request', 'Unreadable message header.')
      const total = 4 + headerBytes + (sizes as number[]).reduce((sum, size) => sum + size, 0)
      if (total > this.maxBytes) throw new NetError('too_large')
      if (buf.length < total) return out
      const parts: Uint8Array[] = []
      let at = 4 + headerBytes
      for (const size of sizes as number[]) {
        parts.push(buf.slice(at, at + size))
        at += size
      }
      delete header.parts
      out.push({ header, parts })
      this.buffered = buf.subarray(total)
    }
  }
}
