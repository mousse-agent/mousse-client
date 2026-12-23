// Reading the phone's clipboard, for Paste. The app's page may not read it by itself on Android, so the phone is asked.
import { Capacitor } from '@capacitor/core'

/** The clipboard's text; undefined when it holds none, or the person or the phone refused. */
export async function readClipboard(): Promise<string | undefined> {
  try {
    if (!Capacitor.isNativePlatform()) return (await navigator.clipboard.readText()) || undefined
    const { Clipboard } = await import('@capacitor/clipboard')
    const { type, value } = await Clipboard.read()
    return type.startsWith('text/') && value ? value : undefined
  } catch {
    return undefined
  }
}
