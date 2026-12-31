// The online providers a computer can be given a key for, for speech only. The same list as the desktop's
// (src/shared/speechProviders.ts): a computer refuses an id it does not know.
import type { SpeechConnection, SpeechKind } from '../../connection/speech'

export interface SpeechProvider {
  id: string
  label: string
  use: SpeechConnection['use']
}

export const SPEECH_PROVIDERS: readonly SpeechProvider[] = [
  { id: 'speech-cartesia', label: 'Cartesia', use: 'both' },
  { id: 'speech-deepgram', label: 'Deepgram', use: 'both' },
  { id: 'speech-elevenlabs', label: 'ElevenLabs', use: 'both' },
  { id: 'speech-groq', label: 'Groq', use: 'both' },
  { id: 'speech-inworld', label: 'Inworld', use: 'speak' },
  { id: 'speech-mistral', label: 'Mistral', use: 'both' },
  { id: 'speech-openai', label: 'OpenAI', use: 'listen' },
  { id: 'speech-openrouter', label: 'OpenRouter', use: 'both' },
  { id: 'speech-sarvam', label: 'Sarvam', use: 'listen' },
  { id: 'speech-soniox', label: 'Soniox', use: 'listen' },
  { id: 'speech-together', label: 'Together AI', use: 'both' },
  { id: 'speech-vercel', label: 'Vercel AI Gateway', use: 'both' },
  { id: 'speech-xai', label: 'xAI', use: 'both' },
]

/** The providers with no key on the computer yet; with `kind`, those that can do it. */
export function connectable(connections: readonly SpeechConnection[], kind?: SpeechKind): SpeechProvider[] {
  const use = kind && (kind === 'dictation' ? 'listen' : 'speak')
  return SPEECH_PROVIDERS.filter((provider) => (!use || provider.use === 'both' || provider.use === use) && !connections.some((entry) => entry.own && entry.id === provider.id))
}

/** Why a key can't be right, before it is sent anywhere. The computer checks the same. */
export function keyProblem(key: string): string | undefined {
  const typed = key.trim()
  if (!typed) return 'Paste the key first.'
  if (!/^[!-~]+$/.test(typed)) return 'An API key has no spaces or special letters.'
  return typed.length > 8192 ? 'That is too long for an API key.' : undefined
}
