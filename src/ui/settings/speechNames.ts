// Names for what a computer only gives ids of: its voices, the mouse each voice wears, the languages a model knows.
import type { SpeechVoice } from '../../connection/speech'
import { BOT_COLOURS, type BotLook } from '../bots/look'

/** Kokoro's ids say it all: `af_heart` is Heart, an American woman's voice. */
const KOKORO = /^([a-z])([fm])_([a-z]+)$/
const ACCENTS: Record<string, string> = { a: 'American', b: 'British', e: 'Spanish', f: 'French', h: 'Hindi', i: 'Italian', j: 'Japanese', p: 'Portuguese', z: 'Mandarin' }

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1)
/** An id made for a machine, that says nothing to a person. */
const opaque = (id: string): boolean => id.length >= 12 && /\d/.test(id) && /[a-z]/i.test(id) && !/[\s_]/.test(id)

/** What a voice is called, with where it is from when its id says so. `at` numbers the ones with no name at all. */
export function voiceName({ id, label }: SpeechVoice, at = 0): { name: string; detail?: string } {
  if (label) {
    const [name, ...rest] = label.split(', ')
    return { name: name!, ...(rest.length ? { detail: capital(rest.join(', ')) } : {}) }
  }
  const kokoro = KOKORO.exec(id)
  if (kokoro) return { name: capital(kokoro[3]!), ...(ACCENTS[kokoro[1]!] ? { detail: `${ACCENTS[kokoro[1]!]}, ${kokoro[2] === 'f' ? 'female' : 'male'}` } : {}) }
  if (opaque(id)) return { name: `Voice ${at + 1}` }
  return { name: capital(id.replace(/[-_]+/g, ' ')) }
}

/** The mice of the voices people hear first; the rest get one of their own from their id, always the same. */
const MICE: Record<string, BotLook> = {
  heart: { colour: 'pink', accessory: 'none', eyes: 'heart' },
  bella: { colour: 'coral', accessory: 'beret', eyes: 'tall' },
  nicole: { colour: 'purple', accessory: 'headphones', eyes: 'tall' },
  kore: { colour: 'teal', accessory: 'goggles', eyes: 'tall' },
  michael: { colour: 'blue', accessory: 'cap', eyes: 'tall' },
  puck: { colour: 'green', accessory: 'beanie', eyes: 'star' },
  emma: { colour: 'yellow', accessory: 'scarf', eyes: 'tall' },
  george: { colour: 'orange', accessory: 'bow_tie', eyes: 'tall' },
}
const WEARS = ['none', 'headphones', 'glasses', 'beret', 'beanie', 'cap', 'scarf', 'bow_tie'] as const
const EYES = ['pill', 'round', 'tall'] as const

export function voiceMouse(id: string): BotLook {
  const known = MICE[(KOKORO.exec(id)?.[3] ?? id).toLowerCase()]
  if (known) return known
  let sum = 7
  for (const letter of id) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0
  return { colour: BOT_COLOURS[sum % BOT_COLOURS.length]!, accessory: WEARS[(sum >>> 4) % WEARS.length]!, eyes: EYES[(sum >>> 8) % EYES.length]! }
}

const CODES: Record<string, string> = { English: 'EN', French: 'FR', German: 'DE', Spanish: 'ES', Italian: 'IT', Portuguese: 'PT', Dutch: 'NL', Hindi: 'HI', Japanese: 'JA', Korean: 'KO', Chinese: 'ZH', Mandarin: 'ZH' }

/** How many languages a model knows, or the one it does, from its description ("99 languages", "English voices"). */
export function modelLanguages(description: string): { text: string; count: number } {
  const count = /^(\d+)\b[^,]*\blanguages\b/.exec(description)
  if (count) return { text: count[1]!, count: Number(count[1]) }
  const one = CODES[/^[A-Z][a-z]+/.exec(description)?.[0] ?? '']
  return one ? { text: one, count: 1 } : { text: '', count: 0 }
}

/** The languages dictation can be told to listen for (mousse/src/renderer/speech/speechPreferences.ts). */
export const DICTATION_LANGUAGES: ReadonlyArray<{ id: string; name: string }> = [
  { id: 'ar', name: 'Arabic' }, { id: 'zh', name: 'Chinese' }, { id: 'nl', name: 'Dutch' }, { id: 'en', name: 'English' },
  { id: 'fr', name: 'French' }, { id: 'de', name: 'German' }, { id: 'el', name: 'Greek' }, { id: 'it', name: 'Italian' },
  { id: 'ja', name: 'Japanese' }, { id: 'ko', name: 'Korean' }, { id: 'pl', name: 'Polish' }, { id: 'pt', name: 'Portuguese' },
  { id: 'es', name: 'Spanish' }, { id: 'vi', name: 'Vietnamese' },
]
/** The small packs that cannot tell the language by themselves, and know these only. */
const TINY = ['en', 'es', 'it', 'pt']

/** What the Language menu offers for the model in use, and the one it shows for what is saved. */
export function languageChoices(modelId: string, saved: string): { choices: Array<{ id: string; name: string }>; picked: string } {
  if (modelId.startsWith('tinyasr')) return { choices: DICTATION_LANGUAGES.filter(({ id }) => TINY.includes(id)), picked: TINY.includes(saved) ? saved : 'en' }
  return { choices: [{ id: 'auto', name: 'Auto' }, ...DICTATION_LANGUAGES], picked: saved }
}
