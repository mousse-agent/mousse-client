/** The web address an image's `src` names: `https:` only, in one spelling (without its `#` part); else null. The desktop's shared/replyImages.ts. */
export function webImageAddress(src: string): string | null {
  const value = src.trim()
  if (!/^https:\/\//i.test(value)) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    url.hash = ''
    return url.href
  } catch {
    return null
  }
}
