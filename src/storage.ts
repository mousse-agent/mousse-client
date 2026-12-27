// Values kept on this phone between starts: secrets in secure storage (the Android Keystore through
// @aparajita/capacitor-secure-storage), public ones in the app's preferences.
import { Preferences } from '@capacitor/preferences'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { SecureStorage } from '@aparajita/capacitor-secure-storage'

async function secureGet(key: string): Promise<string | null> {
  try {
    const item = await SecureStorage.getItem(key)
    return item ?? null
  } catch {
    if (Capacitor.isNativePlatform()) {
      throw new Error('Secure storage is unavailable. Secrets cannot be stored on this device.')
    }
    const { value } = await Preferences.get({ key })
    return value ?? null
  }
}

async function secureSet(key: string, value: string): Promise<void> {
  try {
    await SecureStorage.setItem(key, value)
  } catch {
    if (Capacitor.isNativePlatform()) {
      throw new Error('Secure storage is unavailable. Secrets cannot be stored on this device.')
    }
    await Preferences.set({ key, value })
  }
}

/**
 * Where this phone's computer key and its id live (`src/connection/computerIdentity.ts`). The key is kept in secure
 * storage; the id it gave is recorded apart from it in the app's preferences, so a key that goes missing is noticed
 * instead of being replaced without anyone knowing. The computer's pins (`computerPins.ts`) sit in preferences too:
 * they are public ids.
 */
const COMPUTER_KEY = 'mousse.computer.key.v1'
const COMPUTER_ID_RECORD = 'mousse.computer.id.v1'
const COMPUTER_PINS = 'mousse.computer.pins.v1'
const UNTOLD_COMPUTERS = 'mousse.computers.untold.v1'

export const computerKeyStorage = {
  readKey: (): Promise<string | null> => secureGet(COMPUTER_KEY),
  writeKey: (text: string): Promise<void> => secureSet(COMPUTER_KEY, text),
  async readRecord(): Promise<string | null> {
    const { value } = await Preferences.get({ key: COMPUTER_ID_RECORD })
    return value ?? null
  },
  async writeRecord(computer: string): Promise<void> {
    await Preferences.set({ key: COMPUTER_ID_RECORD, value: computer })
  },
}

export const computerPinStorage = {
  async read(): Promise<string | null> {
    const { value } = await Preferences.get({ key: COMPUTER_PINS })
    return value ?? null
  },
  async write(text: string): Promise<void> {
    await Preferences.set({ key: COMPUTER_PINS, value: text })
  },
}

/** The computers still to be told that this phone forgot them (`src/connection/untoldComputers.ts`). */
export const untoldComputerStorage = {
  async read(): Promise<string | null> {
    const { value } = await Preferences.get({ key: UNTOLD_COMPUTERS })
    return value ?? null
  },
  async write(text: string): Promise<void> {
    await Preferences.set({ key: UNTOLD_COMPUTERS, value: text })
  },
}

async function secureRemove(key: string): Promise<void> {
  try {
    await SecureStorage.removeItem(key)
  } catch {
    if (Capacitor.isNativePlatform()) {
      throw new Error('Secure storage is unavailable. Secrets cannot be stored on this device.')
    }
    await Preferences.remove({ key })
  }
}

/**
 * The reports filed from this phone (src/reports/filedReports.ts): the list (number, title, when) in the app's
 * preferences, and each filing's revoke token apart in secure storage, under the filing's own id (not the issue's
 * number, which two filings can share). A token is read only to revoke its filing.
 */
const FILED_REPORTS = 'mousse.reports.filed.v1'
const reportTokenKey = (id: string) => `mousse.reports.token.${id}`
const REPORT_ATTEMPTS = 'mousse.reports.attempt.'
const reportAttemptKey = (id: string) => REPORT_ATTEMPTS + id

export const filedReportStorage = {
  async read(): Promise<string | null> {
    const { value } = await Preferences.get({ key: FILED_REPORTS })
    if (value !== null && typeof value !== 'string') throw new Error('Couldn’t read Your reports')
    return value
  },
  async write(text: string): Promise<void> {
    await Preferences.set({ key: FILED_REPORTS, value: text })
  },
}

export const reportTokenStorage = {
  get: (id: string): Promise<string | null> => secureGet(reportTokenKey(id)),
  set: (id: string, token: string): Promise<void> => secureSet(reportTokenKey(id), token),
  remove: (id: string): Promise<void> => secureRemove(reportTokenKey(id)),
}

/** A report fingerprint, local filing id and wire signature. The draft itself stays out of duplicate protection. */
export const reportAttemptStorage = {
  get: (id: string): Promise<string | null> => secureGet(reportAttemptKey(id)),
  set: (id: string, attempt: string): Promise<void> => secureSet(reportAttemptKey(id), attempt),
  remove: (id: string): Promise<void> => secureRemove(reportAttemptKey(id)),
  async keys(): Promise<string[]> {
    const keys = await SecureStorage.keys().catch(async (error: unknown) => {
      if (Capacitor.isNativePlatform()) throw error
      return (await Preferences.keys()).keys
    })
    return keys.filter((key) => key.startsWith(REPORT_ATTEMPTS)).map((key) => key.slice(REPORT_ATTEMPTS.length))
  },
}

/** The key that encrypts saved Groups on this phone (groupsCache.ts): in secure storage, never next to what it encrypts. */
export const groupsCacheKeyStorage = {
  get: () => secureGet('groupsCacheKey'),
  set: (value: string) => secureSet('groupsCacheKey', value),
}

const UNSENT = 'mousse.groups.unsent.v1.'
const unsentKey = (owner: string, id: string) => `${UNSENT}${owner}.${id}`
const settling = registerPlugin<{ settle(args: { key: string }): Promise<void> }>('MousseStorage')
/** Secure storage itself, with no other place to fall back on. */
async function sealed() {
  if (!Capacitor.isNativePlatform()) throw new Error('Secure storage is unavailable.')
  // Not the plugin alone: a promise can't settle with it, as it answers to `then` too.
  return { storage: SecureStorage }
}

/**
 * The Group messages no server confirmed yet (`src/ui/groups/unsent.ts`), each whole under its account and ID. They are
 * in secure storage or nowhere.
 */
export const unsentStorage = {
  async ids(owner: string): Promise<string[]> {
    const prefix = unsentKey(owner, '')
    const keys = await (await sealed()).storage.keys()
    return keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length))
  },
  get: async (owner: string, id: string): Promise<string | null> => (await sealed()).storage.getItem(unsentKey(owner, id)),
  /** On the disk when this settles. The iPhone's Keychain answers only then; on Android that is asked for. */
  async set(owner: string, id: string, text: string): Promise<void> {
    const { storage } = await sealed(), key = unsentKey(owner, id)
    await storage.setItem(key, text)
    if (Capacitor.getPlatform() === 'android') await settling.settle({ key: await storage.getKeyPrefix() + key })
  },
  remove: async (owner: string, id: string): Promise<void> => (await sealed()).storage.removeItem(unsentKey(owner, id)),
}
