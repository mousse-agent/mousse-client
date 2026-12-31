// TEST ONLY (ci/chat-scroll-check): the scroll-back checks shared by a Group channel (groups.mjs, real server) and a bot
// chat (bots.mjs, demo build). The page is read over the WebView's debug socket (a debug build's); every touch is adb's
// `input swipe` / `input tap` on the real screen. Each message's words end in "(#n)", so the one at a place is known.
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { sleep } from '../groups-fresh-live/phone.mjs'

const exec = promisify(execFile)
export const FAILED_WORDS = 'Couldn’t load earlier messages'
/** The app's Appearance set to System (its default is its own dark theme), so the OS's light or dark mode decides. */
export const SYSTEM_THEME = `localStorage.setItem('mousse.appearance', JSON.stringify({ theme: 'system', accentColor: '#a785c7' }))`

/**
 * `kind`: 'groups' or 'bots'. `probe`: the page expression of the probe object ({ holdMs, failNext, log }).
 * `expect`: what this build should do ({ jump, spinner, failedLine, stopsAsking }); a difference is a FAIL in the facts.
 */
export function chatCheck({ phone, out, tag, kind, probe, expect, newest, step, record, page: openPage }) {
  const scrollSel = kind === 'groups' ? '.mg-chat__timeline' : '.m-thread__scroll'
  const lineSel = kind === 'groups' ? '.mg-earlier' : '.bot-loading-older'
  const jumpSel = kind === 'groups' ? '.mg-chat__jump > button' : '.bot-jump'
  let page
  const js = async (expression, ms) => {
    for (let tries = 0; ; tries++) {
      try {
        page ??= await openPage()
        return await page.evaluate(expression, ms)
      } catch (error) {
        page?.close(); page = undefined
        if (tries >= 2) throw error
        await sleep(1000)
      }
    }
  }
  let size
  const swipe = async (ms = 250) => {
    size ??= (await phone.shell('wm size')).match(/(\d+)x(\d+)/).slice(1).map(Number)
    const [w, h] = size
    await phone.shell(`input swipe ${Math.round(w / 2)} ${Math.round(h * 0.38)} ${Math.round(w / 2)} ${Math.round(h * 0.78)} ${ms}`)
  }
  /** The scroll box, the loading line, Go to latest and the probe's log, as the page has them now. */
  const state = () => js(`(() => {
    const box = document.querySelector(${JSON.stringify(scrollSel)})
    const line = document.querySelector(${JSON.stringify(lineSel)})
    const spin = line?.querySelector('.m-loading-earlier')
    const jump = document.querySelector(${JSON.stringify(jumpSel)})
    const jr = jump?.getBoundingClientRect()
    const p = ${probe}
    return {
      scrollTop: box ? Math.round(box.scrollTop) : null, fromEnd: box ? Math.round(box.scrollHeight - box.scrollTop - box.clientHeight) : null,
      line: line ? line.textContent.trim().slice(0, 120) : null,
      spinner: spin ? { opacity: Number(getComputedStyle(spin).opacity), animation: getComputedStyle(spin).animationName + ' ' + getComputedStyle(spin).animationDuration + ' ' + getComputedStyle(spin).animationDelay, size: Math.round(spin.getBoundingClientRect().width) } : null,
      jump: jump && jr.width > 0 && jr.bottom > 0 && jr.top < innerHeight ? jump.textContent.trim() : null,
      asks: p ? p.log.length : null,
      dark: matchMedia('(prefers-color-scheme: dark)').matches, theme: document.documentElement.dataset.theme ?? null,
    }
  })()`)
  /** The topmost message fully in view: its number and where its top is, in CSS pixels. */
  const anchor = () => js(`(() => {
    const box = document.querySelector(${JSON.stringify(scrollSel)}); if (!box) return null
    const top = box.getBoundingClientRect().top + 24
    const marked = [...box.querySelectorAll('p, div, span')].filter((el) => /\\(#\\d+\\)$/.test(el.textContent.trim()) && ![...el.children].some((c) => /\\(#\\d+\\)$/.test(c.textContent.trim())))
    const first = marked.find((el) => el.getBoundingClientRect().top >= top)
    return first ? { n: Number(first.textContent.trim().match(/\\(#(\\d+)\\)$/)[1]), top: Math.round(first.getBoundingClientRect().top * 10) / 10 } : null
  })()`)
  const topOf = (n) => js(`(() => {
    const box = document.querySelector(${JSON.stringify(scrollSel)}); if (!box) return null
    const el = [...box.querySelectorAll('p, div, span')].find((el) => el.textContent.trim().endsWith('(#${'${n}'})') && ![...el.children].some((c) => c.textContent.trim().endsWith('(#${'${n}'})')))
    return el ? Math.round(el.getBoundingClientRect().top * 10) / 10 : null
  })()`.replaceAll('${n}', String(n)))
  const log = () => js(`JSON.parse(JSON.stringify(${probe}.log))`)
  const set = (field, value) => js(`(${probe}.${field} = ${JSON.stringify(value)}, true)`)
  const settle = async () => {
    let last
    for (let i = 0; i < 20; i++) {
      const now = (await state()).scrollTop
      if (now === last) return now
      last = now
      await sleep(200)
    }
    return last
  }
  /** Swipes up until the probe logs one more ask, at most `max` swipes; gives the swipes it took, or null. */
  const swipeUntilAsk = async (max = 80) => {
    const before = (await state()).asks
    for (let i = 1; i <= max; i++) {
      await swipe()
      await sleep(350)
      if ((await state()).asks > before) return i
    }
    return null
  }
  /** Swipes up until the view is at its very top (the loading line in sight), at most `max` swipes; gives the swipes. */
  const toTop = async (max = 8) => {
    for (let i = 0; i < max; i++) {
      if ((await settle()) <= 2) return i
      await swipe(); await sleep(300)
    }
    return (await settle()) <= 2 ? max : null
  }
  const film = {
    start() {
      this.at = Date.now()
      this.child = spawn('adb', ['shell', 'screenrecord', '--bit-rate', '6000000', '--time-limit', '60', '/sdcard/scroll-film.mp4'], { stdio: 'ignore' })
      this.ended = new Promise((resolve) => this.child.on('exit', resolve))
    },
    async stop(name) {
      await phone.shell('pkill -INT screenrecord').catch(() => {})
      await Promise.race([this.ended, sleep(10_000)])
      await sleep(800)
      const file = join(out, `${name}.mp4`)
      await phone.run(['pull', '/sdcard/scroll-film.mp4', file], { timeout: 60_000 }).catch(() => {})
      await phone.shell('rm -f /sdcard/scroll-film.mp4').catch(() => {})
      return existsSync(file) ? file : null
    },
  }
  /** A GIF of the film from `from` s for `length` s, and a strip of frames 100 ms apart from `stripFrom` s (top of screen). */
  async function cut(file, name, from, length, stripFrom) {
    const made = {}
    try {
      await exec('ffmpeg', ['-loglevel', 'error', '-y', '-ss', String(Math.max(0, from)), '-t', String(length), '-i', file, '-vf', 'fps=10,scale=360:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse', join(out, `${name}.gif`)], { timeout: 120_000 })
      made.gif = `${name}.gif`
    } catch (error) { made.gifError = String(error.message).slice(0, 200) }
    try {
      await exec('ffmpeg', ['-loglevel', 'error', '-y', '-ss', String(Math.max(0, stripFrom)), '-t', '2', '-i', file, '-vf', 'fps=10,crop=iw:ih*0.42:0:0,scale=216:-1,tile=10x2:padding=4:color=gray', '-frames:v', '1', join(out, `${name}-strip.png`)], { timeout: 120_000 })
      made.strip = `${name}-strip.png`
    } catch (error) { made.stripError = String(error.message).slice(0, 200) }
    return made
  }
  const shot = (n, about) => phone.picture(`${tag}-${n}`, about)
  /** The screen at once (phone.picture first waits on the accessibility tree, which can take longer than a held page). */
  const quick = async (n, about) => {
    writeFileSync(join(out, `${tag}-${n}.png`), await phone.run(['exec-out', 'screencap', '-p'], { binary: true }))
    phone.pictures.push({ name: `${tag}-${n}`, about })
    const nodes = await phone.screen().catch(() => [])
    writeFileSync(join(out, `${tag}-${n}.txt`), nodes.filter((node) => node.name).map((node) => `${node.kind}: ${node.name}`).join('\n') + '\n')
    return nodes
  }
  const judge = (what, ok, detail) => record(`${tag}: ${what}`, ok, detail)

  return {
    state, swipe, settle, set, log,
    async run() {
      const facts = {}
      // 1. At the newest end: no Go to latest.
      await step(`${tag}: opens at the newest message, with no Go to latest`, async () => {
        await phone.look('the newest message on screen', 30_000, () => phone.says(newest))
        await sleep(1500)
        const s = await state()
        await shot('1-newest', 'Opened at the newest message')
        facts.opened = s
        if (s.jump || (await phone.find('Go to latest'))) throw new Error(`Go to latest shows at the newest message: ${JSON.stringify(s)}`)
        return s
      })
      // 2. Scrolled up mid-history: Go to latest over the messages (expected only where the build has it).
      const up = await step(`${tag}: scrolled up mid-history, Go to latest ${expect.jump ? 'shows' : 'is not there (before)'}`, async () => {
        await set('holdMs', 0)
        for (let i = 0; i < 3; i++) { await swipe(600); await sleep(500) }
        await settle()
        await sleep(600)
        const s = await state()
        const node = await phone.find('Go to latest')
        await shot('2-scrolled-up', expect.jump ? 'Scrolled up mid-history: Go to latest floats over the messages' : 'Scrolled up mid-history')
        const shown = !!(s.jump && node)
        if (shown !== expect.jump) throw new Error(`Go to latest ${shown ? 'shows' : 'is not shown'}: ${JSON.stringify({ ...s, a11y: !!node })}`)
        return { ...s, a11y: node ? { x: node.x, y: node.y } : null }
      })
      // 2b. A message held (selected): no Go to latest while selecting; back once the selection is let go of.
      if (expect.select && up?.a11y) {
        await step(`${tag}: a long press selects a message and Go to latest hides; a tap elsewhere lets go of it and brings it back`, async () => {
          const [, h] = size ?? (await phone.shell('wm size')).match(/(\d+)x(\d+)/).slice(1).map(Number)
          const target = (await phone.screen()).find((node) => /\(#\d+\)$/.test(node.name) && node.y > h * 0.35 && node.y < h * 0.6)
          if (!target) throw new Error('no message in the middle of the screen')
          await phone.shell(`input swipe ${target.x} ${target.y} ${target.x} ${target.y} 1000`)
          await sleep(1000)
          const held = await state()
          const nodes = await shot('2b-selected', 'A message held (selected): no Go to latest while selecting')
          const selected = nodes.some((node) => node.name === 'Deselect message')
          const pillWhileHeld = !!held.jump || nodes.some((node) => node.name === 'Go to latest')
          if (!selected) throw new Error(`no selection after the long press: ${JSON.stringify({ held, message: target.name })}`)
          // A tap on another message well below lets go of the selection (it does not select that one too).
          const other = nodes.find((node) => /\(#\d+\)$/.test(node.name) && node.y > target.y + h * 0.15 && node.y < h * 0.72)
          if (!other) throw new Error('no other message to tap')
          await phone.shell(`input tap ${other.x} ${other.y}`)
          await sleep(1200)
          const after = await state()
          const afterNodes = await shot('2c-let-go', 'A tap elsewhere let go of the selection: Go to latest is back, the view where it was')
          const back = afterNodes.findLast((node) => node.enabled && node.name === 'Go to latest')
          const result = { message: target.name, tapped: other.name, pillWhileHeld, stillSelected: afterNodes.some((node) => node.name === 'Deselect message'), pillAfter: !!(after.jump && back), viewMoved: after.scrollTop - held.scrollTop, held, after }
          if (result.stillSelected) throw new Error(`still selected after the tap: ${JSON.stringify(result)}`)
          if (pillWhileHeld) throw new Error(`Go to latest shows while a message is selected: ${JSON.stringify(result)}`)
          if (!result.pillAfter) throw new Error(`Go to latest is not back after Cancel selection: ${JSON.stringify(result)}`)
          up.a11y = { x: back.x, y: back.y }
          return result
        })
      }
      // 3. Tap: at the newest, and the pill gone.
      if (up?.a11y) {
        await step(`${tag}: a tap on Go to latest goes to the newest message, and Go to latest goes`, async () => {
          await phone.shell(`input tap ${up.a11y.x} ${up.a11y.y}`)
          await sleep(1800)
          await settle()
          const s = await state()
          await shot('3-after-jump', 'After the tap on Go to latest: at the newest message, no Go to latest')
          if (s.jump || (await phone.find('Go to latest'))) throw new Error(`Go to latest still shows: ${JSON.stringify(s)}`)
          if (s.fromEnd > 8 || !(await phone.says(newest))) throw new Error(`not at the newest message: ${JSON.stringify(s)}`)
          return s
        })
      }
      // 4. An older page held 4 s: the loading line, the reading place, one ask per page.
      await step(`${tag}: scrolled to the top, the older page loads with ${expect.spinner ? 'the spinner' : 'the words (before)'}, the place is kept, one ask`, async () => {
        await set('failNext', 0)
        await set('holdMs', 15000)
        film.start()
        await sleep(1500)
        const swipes = await swipeUntilAsk()
        const askedAt = (Date.now() - film.at) / 1000
        if (!swipes) throw new Error('no older page was asked in 80 swipes')
        const early = await state()
        const asks = early.asks
        // On to the very top while the page is on its way (more swipes, and no second ask), so the line is in sight.
        const topSwipes = await toTop()
        const before = await anchor()
        const loading = await state()
        await quick('4-loading', expect.spinner ? 'An older page on its way: the small spinner above the messages' : 'An older page on its way: the words "Loading earlier messages…"')
        // The page comes (after the hold); the same message must stay where it was.
        await phone.look('the older page answered', 30_000, async () => (await log()).at(-1)?.outcome === 'answered' || undefined)
        await sleep(1200)
        const after = before ? await topOf(before.n) : null
        const done = await state()
        await shot('5-loaded', 'The older page came: the same message at the same place')
        await sleep(500)
        const filmed = await film.stop(`${tag}-loading`)
        const cuts = filmed ? await cut(filmed, `${tag}-loading`, askedAt - 1.2, 6.5, askedAt - 0.3) : { film: 'none' }
        const entries = await log()
        const asked = entries.slice(asks - 1)
        const perPage = {}
        for (const one of entries) perPage[one.beforeSeq ?? one.before] = (perPage[one.beforeSeq ?? one.before] ?? 0) + 1
        const result = { swipes, topSwipes, early, askedAtFilmS: Math.round(askedAt * 10) / 10, loading, anchor: before, anchorTopAfter: after, moved: before && after !== null ? Math.round((after - before.top) * 10) / 10 : null, done, asksSincePage: asked.length, perPage, cuts }
        facts.loading = result
        if (expect.spinner && !loading.spinner) throw new Error(`no spinner while the page was on its way: ${JSON.stringify(result)}`)
        if (!expect.spinner && loading.spinner) throw new Error(`a spinner in the before build: ${JSON.stringify(result)}`)
        if (asked.length !== 1) throw new Error(`${asked.length} asks for one page: ${JSON.stringify(result)}`)
        if (result.moved === null || Math.abs(result.moved) > 2) throw new Error(`the reading place moved: ${JSON.stringify(result)}`)
        return result
      })
      // 5. An older page that fails: the line, no more asks on scrolling, Retry brings it.
      await step(`${tag}: an older page fails: ${expect.failedLine ? '"Couldn’t load earlier messages · Retry", no more asks until Retry, Retry loads it' : 'what the before build does'}`, async () => {
        await set('holdMs', 1500)
        if (expect.failCode) await set('failCode', expect.failCode)
        await set('failNext', 1)
        const swipes = await swipeUntilAsk()
        if (!swipes) throw new Error('no older page was asked in 80 swipes')
        await phone.look('the page failed', 15_000, async () => (await log()).at(-1)?.outcome.startsWith('failed') || undefined)
        const asksAtFailure = (await log()).length
        // On to the very top and on swiping there: a build that stops asking asks nothing more.
        const topSwipes = await toTop()
        for (let i = 0; i < 3; i++) { await swipe(); await sleep(600) }
        await sleep(1600)
        await settle()
        const asksAfterSwipes = (await log()).length - asksAtFailure
        const failedState = await state()
        const nodes = await shot('6-failed', expect.failedLine ? 'An older page failed: "Couldn’t load earlier messages · Retry" at the top, and swiping asks nothing more' : 'An older page failed, then more swipes')
        const words = nodes.some((node) => node.name.includes(FAILED_WORDS))
        const retry = nodes.findLast((node) => node.enabled && node.name === 'Retry')
        const result = { swipes, failedState, failedWords: words, retry: !!retry, topSwipes, asksAfterSwipesAtTop: asksAfterSwipes }
        if (expect.failedLine && (!words || !retry)) throw new Error(`no "${FAILED_WORDS} · Retry": ${JSON.stringify(result)}`)
        if (expect.stopsAsking && asksAfterSwipes !== 0) throw new Error(`scrolling asked ${asksAfterSwipes} more time(s) after the failure: ${JSON.stringify(result)}`)
        const retryNow = (await phone.screen()).findLast((node) => node.enabled && node.name === 'Retry')
        if (retryNow) {
          await set('holdMs', 0)
          const n = (await log()).length
          await phone.shell(`input tap ${retryNow.x} ${retryNow.y}`)
          await phone.look('Retry asked and the page answered', 20_000, async () => { const l = await log(); return (l.length > n && l.at(-1).outcome === 'answered') || undefined })
          await sleep(1500)
          const nodesAfter = await shot('7-retried', 'After Retry: the page came, the failure line gone')
          result.afterRetry = { asks: (await log()).length - n, failedWordsGone: !nodesAfter.some((node) => node.name.includes(FAILED_WORDS)), state: await state() }
          if (expect.failedLine && !result.afterRetry.failedWordsGone) throw new Error(`the failure line stays after Retry: ${JSON.stringify(result)}`)
        } else if (expect.failedLine) throw new Error('no Retry to tap')
        facts.failure = result
        return result
      })
      if (expect.unreachable) {
        await step(`${tag}: an older page fails as unreachable (peer_offline): ${expect.unreachable === 'keepsPaging' ? 'no failure line, scrolling pages on' : 'what this build does'}`, async () => {
          await set('holdMs', 1500)
          await set('failCode', 'peer_offline')
          await set('failNext', 1)
          const swipes = await swipeUntilAsk()
          if (!swipes) throw new Error('no older page was asked in 80 swipes')
          await phone.look('the page failed', 15_000, async () => (await log()).at(-1)?.outcome.startsWith('failed') || undefined)
          const asksAtFailure = (await log()).length
          await toTop()
          for (let i = 0; i < 3; i++) { await swipe(); await sleep(600) }
          await sleep(2500)
          await settle()
          const after = await log()
          const nodes = await shot('6b-unreachable', 'An older page failed as unreachable, then more swipes at the top')
          const result = { swipes, failedWords: nodes.some((node) => node.name.includes(FAILED_WORDS)), retry: nodes.some((node) => node.enabled && node.name === 'Retry'), asksAfter: after.length - asksAtFailure, answeredAfter: after.slice(asksAtFailure).filter((one) => one.outcome === 'answered').length, state: await state() }
          if (expect.unreachable === 'keepsPaging' && (result.failedWords || result.asksAfter < 1 || result.answeredAfter < 1)) throw new Error(`not paging on after an unreachable page: ${JSON.stringify(result)}`)
          await phone.look('the page answered', 30_000, async () => (await log()).at(-1)?.outcome !== 'asked' || undefined).catch(() => {})
          return result
        })
      }
      // 6. Dark: the same loading line and Go to latest, with the system in dark mode (noted, never failed).
      try {
        await phone.shell('cmd uimode night yes')
        await sleep(2500)
        await set('failNext', 0)
        await set('holdMs', 15000)
        await swipe(600); await sleep(800)
        const darkUp = await state()
        const swipes = await swipeUntilAsk(40)
        await toTop()
        await sleep(500)
        const s = await state()
        await quick('8-dark', 'Dark: an older page on its way, scrolled up')
        facts.dark = { darkUp, swipes, state: s }
        record(`${tag}: noted: dark mode (prefers-color-scheme ${s.dark ? 'dark' : 'still light'}), page asked after ${swipes ?? 'no'} swipes`, true, facts.dark)
        await phone.look('the page answered', 30_000, async () => (await log()).at(-1)?.outcome !== 'asked' || undefined).catch(() => {})
      } catch (error) {
        record(`${tag}: noted: dark-mode shot not taken`, true, String(error.message).slice(0, 200))
      } finally {
        await phone.shell('cmd uimode night no').catch(() => {})
      }
      facts.asks = await log().catch(() => null)
      writeFileSync(join(out, `${tag}-facts.json`), JSON.stringify(facts, null, 2))
      page?.close()
      return facts
    },
  }
}
