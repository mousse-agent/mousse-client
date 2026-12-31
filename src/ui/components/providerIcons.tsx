import mousseMark from '../assets/mousse_logo_icon.svg?url'
// The desktop's provider marks (mousse/src/renderer/lib/providerIcons.tsx), from the same SVG assets.
const ASSET_URLS = import.meta.glob('../assets/provider-icons/*.svg', { eager: true, query: '?url', import: 'default' }) as Record<string, string>

function asset(name: string): string | undefined {
  return ASSET_URLS[`../assets/provider-icons/${name}.svg`]
}

/** Icon name → asset file; monochrome marks follow the text color through a CSS filter. */
/** Claude's brand orange, for the Claude and Anthropic marks (the desktop's providerIcons.tsx). */
const CLAUDE_ORANGE = '#D97757'

const ASSETS: Record<string, { file: string; monochrome?: boolean; color?: string }> = {
  antgroup: { file: 'antgroup-color' },
  antigravity: { file: 'antigravity-color' },
  anthropic: { file: 'anthropic', monochrome: true, color: CLAUDE_ORANGE },
  claude: { file: 'claude', monochrome: true, color: CLAUDE_ORANGE },
  aws: { file: 'aws-color' },
  azure: { file: 'azure-color' },
  baseten: { file: 'baseten', monochrome: true },
  cerebras: { file: 'cerebras-color' },
  cloudflare: { file: 'cloudflare-color' },
  cohere: { file: 'cohere-color' },
  copilot: { file: 'copilot-color' },
  cursor: { file: 'cursor', monochrome: true },
  deepseek: { file: 'deepseek-color' },
  fireworks: { file: 'fireworks-color' },
  github: { file: 'github', monochrome: true },
  google: { file: 'google-color' },
  groq: { file: 'groq', monochrome: true },
  huggingface: { file: 'huggingface-color' },
  kimi: { file: 'kimi-color' },
  meta: { file: 'meta-color' },
  minimax: { file: 'minimax-color' },
  mistral: { file: 'mistral-color' },
  moonshot: { file: 'moonshot', monochrome: true },
  nvidia: { file: 'nvidia-color' },
  openai: { file: 'openai', monochrome: true },
  opencode: { file: 'opencode', monochrome: true },
  'opencode-go': { file: 'opencode', monochrome: true },
  openrouter: { file: 'openrouter-color' },
  qwen: { file: 'qwen-color' },
  together: { file: 'together-color' },
  vercel: { file: 'vercel', monochrome: true },
  xai: { file: 'xai', monochrome: true },
  xiaomi: { file: 'xiaomimimo', monochrome: true },
  zai: { file: 'zai', monochrome: true },
  zhipu: { file: 'zhipu-color' }
}

/**
 * Maps a provider id to a mark, as the desktop's normalizeProviderId (renderer/lib/providerIcons.tsx): legacy names
 * (`codex`, `claude-subscription`), instance ids (`pi:<provider>`, added `<driver>:<slug>`) and pi-ai provider ids.
 * A local model server (`local-<slug>`) is `local`, never a model maker's brand.
 */
export function normalizeProviderId(providerId: string): string {
  let id = providerId.trim().toLowerCase()
  if (id.startsWith('acp:')) return 'acp'
  if (id.startsWith('pi:') && id.length > 3) id = id.slice(3)
  else if (/^[a-z-]+:./.test(id)) id = id.slice(0, id.indexOf(':'))
  if (id.startsWith('local-') || id === 'local') return 'local'
  if (id === 'claude' || id === 'claude-subscription') return 'claude'
  if (id === 'codex' || id === 'openai-codex') return 'openai'
  if (id.includes('antigravity')) return 'antigravity'
  if (id.includes('anthropic')) return 'anthropic'
  if (id.includes('ant-ling') || id.includes('antling')) return 'antgroup'
  if (id.includes('azure')) return 'azure'
  if (id.includes('openai')) return 'openai'
  if (id.includes('opencode-go')) return 'opencode-go'
  if (id.includes('opencode')) return 'opencode'
  if (id.includes('google') || id.includes('gemini') || id.includes('vertex')) return 'google'
  if (id.includes('amazon') || id.includes('bedrock')) return 'aws'
  if (id.includes('baseten')) return 'baseten'
  if (id.includes('cerebras')) return 'cerebras'
  if (id.includes('cloudflare')) return 'cloudflare'
  if (id.includes('copilot') || id.includes('github')) return 'copilot'
  if (id.includes('fireworks')) return 'fireworks'
  if (id.includes('huggingface')) return 'huggingface'
  if (id.includes('kimi')) return 'kimi'
  if (id.includes('minimax')) return 'minimax'
  if (id.includes('moonshot')) return 'moonshot'
  if (id.includes('nvidia')) return 'nvidia'
  if (id.includes('openrouter')) return 'openrouter'
  if (id.includes('deepseek')) return 'deepseek'
  if (id.includes('xai') || id.includes('grok')) return 'xai'
  if (id.includes('mistral')) return 'mistral'
  if (id.includes('groq')) return 'groq'
  if (id.includes('meta') || id.includes('llama')) return 'meta'
  if (id.includes('cohere')) return 'cohere'
  if (id.includes('qwen')) return 'qwen'
  if (id.includes('together')) return 'together'
  if (id.includes('vercel')) return 'vercel'
  if (id.includes('xiaomi')) return 'xiaomi'
  if (id.includes('zhipu') || id.includes('glm')) return 'zhipu'
  if (id === 'zai' || id.startsWith('zai-') || id.includes('z-ai')) return 'zai'
  // Cursor is now Grok Build, under the Grok mark.
  if (id.includes('cursor')) return 'xai'
  return id
}

/** The maker of a provider's own models, as a model brand id: Claude Code's models are Anthropic's, Antigravity's Google's. */
export function providerMakerId(providerId: string): string {
  const id = normalizeProviderId(providerId)
  return id === 'claude' ? 'anthropic' : id === 'antigravity' ? 'google' : id
}

/** A local model, or a provider Mousse has no mark for, shows Mousse's own mark (the desktop's local mark). */
function MousseMark({ size }: { size: number }) {
  return <img src={mousseMark} width={size} height={size} alt="" aria-hidden className="m-provider-icon" data-mark="mousse" />
}

/** Whether a provider has a mark of its own here. */
export function hasProviderMark(providerId: string): boolean {
  return normalizeProviderId(providerId) in ASSETS
}

export function ProviderIcon({ providerId, size = 14 }: { providerId: string; size?: number }) {
  const key = normalizeProviderId(providerId)
  const entry = ASSETS[key]
  const src = entry && asset(entry.file)
  if (!entry || !src) return <MousseMark size={size} />
  // A one-ink mark with a brand colour is drawn as a mask in that colour, as the desktop does; one without follows the
  // text through the filter below.
  if (entry.monochrome && entry.color) {
    const mask = `url("${src}") center / contain no-repeat`
    return (
      <span
        aria-hidden
        data-mark={key}
        className="m-provider-icon"
        style={{ display: 'inline-block', flex: 'none', width: size, height: size, backgroundColor: entry.color, WebkitMask: mask, mask }}
      />
    )
  }
  return (
    <img
      src={src}
      width={size}
      height={size}
      alt=""
      aria-hidden
      data-mark={key}
      className={`m-provider-icon${entry.monochrome ? ' m-provider-icon--mono' : ''}`}
    />
  )
}
