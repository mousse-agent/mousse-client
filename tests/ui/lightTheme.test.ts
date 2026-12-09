import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildAccentCssVars } from '../../src/ui/theme/accentPalette'
import { ACCENT_COLORS } from '../../src/ui/theme/appearance'

/**
 * The light theme, read from the real tokens (tokens.css plus the light surfaces applyAppearance derives from the
 * accent), for every accent. WCAG 2 contrast: 4.5:1 for ordinary text.
 */

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const tokensCss = read('src/ui/theme/tokens.css')

const LIGHT = "html[data-theme='light']"
const DARK = "html[data-theme='blacksphere-plus']"

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A custom property in the first rule whose selector is `selector`, or undefined. */
function token(selector: string, name: string): string | undefined {
  for (const match of tokensCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (match[1]!.trim() !== selector) continue
    const value = match[2]!.match(new RegExp(`(?:^|[;\\s])${escape(name)}\\s*:\\s*([^;]+);`))
    if (value) return value[1]!.trim()
  }
  return undefined
}

function required(selector: string, name: string): string {
  const value = token(selector, name)
  if (value === undefined) throw new Error(`No ${name} in ${selector}`)
  return value
}

type Rgba = { r: number; g: number; b: number; a: number }

function parseColor(value: string): Rgba {
  const hex = value.match(/^#([0-9a-f]{6})$/i)
  if (hex) {
    const n = parseInt(hex[1]!, 16)
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 }
  }
  const rgba = value.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/)
  if (rgba) return { r: +rgba[1]!, g: +rgba[2]!, b: +rgba[3]!, a: rgba[4] === undefined ? 1 : +rgba[4] }
  throw new Error(`Unparsed colour: ${value}`)
}

/** Paints `top` over an opaque `bottom`. */
const over = (top: Rgba, bottom: Rgba): Rgba => ({
  r: top.r * top.a + bottom.r * (1 - top.a),
  g: top.g * top.a + bottom.g * (1 - top.a),
  b: top.b * top.a + bottom.b * (1 - top.a),
  a: 1
})

/** `color-mix(in srgb, c p%, transparent)`. */
const alpha = (c: Rgba, p: number): Rgba => ({ ...c, a: (c.a * p) / 100 })

function luminance({ r, g, b }: Rgba): number {
  const channel = (v: number) => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrast(fg: Rgba, bg: Rgba): number {
  const top = fg.a < 1 ? over(fg, bg) : fg
  const [hi, lo] = [luminance(top), luminance(bg)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

/** The percentage of `var(--name)` in a `color-mix(in srgb, var(--name) N%, …)`. */
function mixPercent(value: string, name: string): number {
  const match = value.match(new RegExp(`var\\(${escape(name)}\\)\\s+([\\d.]+)%`))
  if (!match) throw new Error(`No ${name} percentage in ${value}`)
  return +match[1]!
}

const primary = parseColor(required(LIGHT, '--text-primary'))
const secondary = parseColor(required(LIGHT, '--text-secondary'))
const faint = alpha(primary, mixPercent(required(LIGHT, '--ui-faint'), '--text-primary'))
const raised = parseColor(required(LIGHT, '--ui-raised'))

/** --ui-ink: the text colour leaning to the accent's deepest shade, by the share light gives it. */
function ink(deep: Rgba): Rgba {
  const share = mixPercent(required(LIGHT, '--ui-ink'), '--mousse-deep') / 100
  return over({ ...deep, a: share }, primary)
}

/** Every light surface, fill and tint that secondary and faint text sit on, for one accent. */
function surfaces(accentHex: string): Record<string, Rgba> {
  const vars = buildAccentCssVars(accentHex)
  const accent = parseColor(vars['--accent']!)
  const page = parseColor(vars['--surface-light-base']!)
  const strong = parseColor(vars['--surface-light-strong']!)
  const soft = parseColor(vars['--surface-light-soft']!)
  const shade = ink(parseColor(vars['--mousse-deep']!))
  const fill = mixPercent(required(LIGHT, '--ui-fill'), '--ui-ink')
  const fillStrong = mixPercent(required(LIGHT, '--ui-fill-strong'), '--ui-ink')
  const tint = mixPercent(required(LIGHT, '--accent-tint'), '--accent')
  const tintStrong = mixPercent(required(LIGHT, '--accent-tint-strong'), '--accent')
  const bubble = mixPercent(required(LIGHT, '--an-user-message-bg'), '--ui-ink')
  return {
    page,
    'strong surface': strong,
    'soft surface': soft,
    'raised white': raised,
    'fill on the page': over(alpha(shade, fill), page),
    'strong fill on the page': over(alpha(shade, fillStrong), page),
    'fill on white': over(alpha(shade, fillStrong), raised),
    'accent tint on the page': over(alpha(accent, tint), page),
    'strong accent tint on the page': over(alpha(accent, tintStrong), page),
    'accent tint on white': over(alpha(accent, tintStrong), raised),
    'prompt bubble': over(alpha(shade, bubble), page)
  }
}

describe('light theme tokens', () => {
  it.each(ACCENT_COLORS.map((accent) => [accent.label, accent.value]))('keeps secondary and faint text at 4.5:1 with the %s accent', (_label, accent) => {
    const failures: string[] = []
    for (const [name, surface] of Object.entries(surfaces(accent))) {
      const s = contrast(secondary, surface)
      const f = contrast(faint, surface)
      if (s < 4.5) failures.push(`secondary on ${name}: ${s.toFixed(2)}`)
      if (f < 4.5) failures.push(`faint on ${name}: ${f.toFixed(2)}`)
    }
    expect(failures).toEqual([])
  })

  it('keeps faint text lighter than secondary text, so the two still rank', () => {
    const page = parseColor(buildAccentCssVars(ACCENT_COLORS[0].value)['--surface-light-base']!)
    expect(contrast(faint, page)).toBeLessThan(contrast(secondary, page))
  })

  it('mixes neutral fills from the accent-leaning ink in light and from the text colour in dark', () => {
    expect(required(':root', '--ui-ink')).toBe('var(--text-primary)')
    expect(token(DARK, '--ui-ink')).toBeUndefined()
    expect(required(LIGHT, '--ui-ink')).toMatch(/var\(--mousse-deep\).*var\(--text-primary\)/)
    for (const name of ['--ui-hover', '--ui-pressed', '--ui-line', '--ui-line-strong', '--ui-fill', '--ui-fill-strong']) {
      expect(required(':root', name), name).toContain('var(--ui-ink)')
    }
  })

  it('lays floating and raised controls on the raised white, as the composer is', () => {
    for (const name of ['--floating-surface', '--ui-float-fill', '--ui-chip', '--ui-inset']) {
      expect(required(LIGHT, name), name).toBe('var(--ui-raised)')
    }
  })
})
