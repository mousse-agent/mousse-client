/**
 * One object URL per file on this phone, shared by everything that shows it (the composer's tile, the message on its
 * way, then the sent message): the picture is decoded once, so each next place shows it on its first frame. Let go
 * when the last holder does.
 */
const urls = new Map<Blob, { url: string; users: number }>()

export function holdFileUrl(file: Blob): string | undefined {
  if (typeof URL.createObjectURL !== 'function') return undefined
  let entry = urls.get(file)
  if (!entry) urls.set(file, (entry = { url: URL.createObjectURL(file), users: 0 }))
  entry.users++
  return entry.url
}

/** The URL `holdFileUrl` gave, while someone holds it. */
export function heldFileUrl(file: Blob): string | undefined {
  return urls.get(file)?.url
}

export function releaseFileUrl(file: Blob): void {
  const entry = urls.get(file)
  if (!entry || --entry.users > 0) return
  urls.delete(file)
  if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(entry.url)
}
