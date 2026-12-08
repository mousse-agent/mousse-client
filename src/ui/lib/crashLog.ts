// The phone's last crash, kept by the Android app (CrashLog.java) so it can be read without adb. Copy diagnostics
// includes it. Nothing is uploaded.
import { Capacitor, registerPlugin } from '@capacitor/core'

interface MousseCrashLogPlugin {
  read(): Promise<{ text?: string }>
  clear(): Promise<void>
}

let plugin: MousseCrashLogPlugin | undefined

/** The last crash's time, thread and stack; null when there is none or this is not the Android app. */
export async function readLastCrash(): Promise<string | null> {
  if (Capacitor.getPlatform() !== 'android') return null
  try {
    plugin ??= registerPlugin<MousseCrashLogPlugin>('MousseCrashLog')
    const { text } = await plugin.read()
    return text?.trim() ? text.trim() : null
  } catch {
    return null
  }
}
