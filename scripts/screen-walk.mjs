#!/usr/bin/env node
// Scripted light/dark screenshot walk of the key screens, against the fake connection.
//
//   npm run screens                       # writes to screens/ (gitignored)
//   npm run screens -- --out ~/shots      # or anywhere else
//   npm run screens -- --only thread      # screens whose name contains "thread"
//   npm run screens -- --only usage --width 360 --height 1800 --text-scale 1.3
//                                         # narrow, tall enough for the whole tab, text 130% as Android's font size
//
// Needs a Chromium for Playwright once: `npx playwright install chromium`.
// Starts its own Vite dev server with VITE_FAKE_CONNECTION=1 on a free port.
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Each screen is a demo deep link (src/ui/dev/demoRoutes.ts), optionally with a step to run first. */
export const SCREENS = [
  { name: 'sign-in', query: '' },
  { name: 'home', query: '?signedIn' },
  { name: 'thread', query: '?signedIn&screen=thread:node-studio:t-redesign' },
  { name: 'new-thread', query: '?signedIn&screen=new:node-studio' },
  { name: 'settings', query: '?signedIn&speechSet&screen=settings' },
  { name: 'settings-account', query: '?signedIn&plusLinked&screen=settings:account' },
  { name: 'settings-devices', query: '?signedIn&screen=settings:devices' },
  { name: 'settings-voice', query: '?signedIn&speechSet&screen=settings:voice:node-studio', ready: '.s-glass--voice' },
  { name: 'settings-models', query: '?signedIn&speechSet&screen=settings:models:node-studio:dictation', ready: '.s-model' },
  { name: 'bot-chat', query: '?signedIn&screen=bot:node-studio:bot-inbox' },
  { name: 'groups', query: '?signedIn', tab: 'groups', ready: '.m-chat-row' },
  // Usage limits across several computers, with synthetic accounts (src/ui/dev/fakeUsageLimits.ts).
  { name: 'usage', query: '?signedIn&usageDemo&screen=usage', ready: '.usage-page[aria-busy="false"]' }
]
const THEMES = ['light', 'dark']

function parseArgs(argv) {
  const args = { out: path.join(root, 'screens'), only: '', width: 390, height: 844, textScale: 1 }
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]
    const value = argv[i + 1]
    if (key === '--out' && value) { args.out = path.resolve(value); i++ }
    else if (key === '--only' && value) { args.only = value; i++ }
    else if (key === '--width' && value) { args.width = Number(value); i++ }
    else if (key === '--height' && value) { args.height = Number(value); i++ }
    else if (key === '--text-scale' && value) { args.textScale = Number(value); i++ }
    else throw new Error(`Unknown argument ${key}`)
  }
  for (const name of ['width', 'height', 'textScale']) {
    if (!Number.isFinite(args[name]) || args[name] <= 0) throw new Error(`--${name === 'textScale' ? 'text-scale' : name} must be a number above 0`)
  }
  return args
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const screens = SCREENS.filter((s) => s.name.includes(args.only))
  if (screens.length === 0) throw new Error(`No screen matches "${args.only}"`)
  await mkdir(args.out, { recursive: true })

  process.env.VITE_FAKE_CONNECTION = '1'
  const server = await createServer({ root, logLevel: 'error', server: { port: 0, strictPort: false } })
  await server.listen()
  const base = server.resolvedUrls.local[0].replace(/\/$/, '')
  const failures = []
  let browser
  try {
    try {
      browser = await chromium.launch()
    } catch (error) {
      console.error(`Could not start Chromium: ${error.message.split('\n')[0]}\nRun \`npx playwright install chromium\` once, then try again.`)
      process.exitCode = 1
      return
    }
    for (const theme of THEMES) {
      const context = await browser.newContext({
        viewport: { width: args.width, height: args.height },
        deviceScaleFactor: 2,
        colorScheme: theme,
        isMobile: true,
        hasTouch: true
      })
      // The app's own theme setting wins over the system scheme, so pick it explicitly.
      const appearance = JSON.stringify({ theme: theme === 'light' ? 'light' : 'mousse-dark' })
      await context.addInitScript((value) => { localStorage.setItem('mousse.appearance', value) }, appearance)
      for (const screen of screens) {
        const page = await context.newPage()
        const errors = []
        page.on('pageerror', (error) => errors.push(error.message))
        page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()) })
        const file = path.join(args.out, `${screen.name}-${theme}.png`)
        try {
          if (screen.tab) await page.addInitScript((tab) => { localStorage.setItem('mousse.sidebar.tab', tab) }, screen.tab)
          await page.goto(`${base}/${screen.query}`, { waitUntil: 'networkidle' })
          await page.waitForFunction(() => document.getElementById('root')?.childElementCount > 0)
          if (screen.ready) await page.waitForSelector(screen.ready, { timeout: 15_000 })
          await page.waitForTimeout(600) // let entry transitions settle
          // Android's font size scales text, not the layout: every font size and line height grows by the factor.
          if (args.textScale !== 1) {
            await page.evaluate((scale) => {
              const sizes = [...document.querySelectorAll('body *')].map((element) => {
                const style = getComputedStyle(element)
                return [element, parseFloat(style.fontSize), style.lineHeight.endsWith('px') ? parseFloat(style.lineHeight) : undefined]
              })
              for (const [element, size, line] of sizes) {
                element.style.fontSize = `${size * scale}px`
                if (line !== undefined) element.style.lineHeight = `${line * scale}px`
              }
            }, args.textScale)
            await page.waitForTimeout(200)
          }
          await page.screenshot({ path: file })
          if (errors.length) failures.push(`${screen.name} (${theme}): ${errors.join(' | ')}`)
          console.log(`${errors.length ? '!' : '✓'} ${path.relative(process.cwd(), file)}`)
        } catch (error) {
          failures.push(`${screen.name} (${theme}): ${error.message}`)
          console.log(`✗ ${screen.name} (${theme})`)
        } finally {
          await page.close()
        }
      }
      await context.close()
    }
  } finally {
    await browser?.close()
    await server.close()
  }
  if (failures.length) {
    console.error(`\n${failures.length} screen(s) had errors:\n- ${failures.join('\n- ')}`)
    process.exitCode = 1
  } else {
    console.log(`\n${screens.length * THEMES.length} screenshots in ${args.out}`)
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
