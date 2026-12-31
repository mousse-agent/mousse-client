// TEST ONLY (ci/voice-noise-resume-live). The four scenarios of PR #574 (a reply held over a sound plays on ~10 s after
// it), run the same way in desktop Chromium (browser-check.mjs) and on the emulator (drive.mjs). Each one: a question is
// said, the long demo reply speaks, then a sound is said over it whose transcript the probe controls (`__probe.hear`).
// The environment gives `probe(expression)` (the page), `tap(label)` (a real tap on the button with that aria-label),
// `picture(name, about)` and `log`. Everything is timed by the probe's own events (performance.now in the page).
export const SCENARIOS = {
  // 1. Its words never come back.
  never: { plan: 'never', about: 'the sound\'s transcript never comes back' },
  // 2. The computer writes the sound as a tag.
  blank: { plan: '[BLANK_AUDIO]', about: 'the sound\'s transcript is "[BLANK_AUDIO]"' },
  // 3. End voice chat is tapped while the reply is held (no tap-to-stop button shows then); a late "um" follows.
  end: { plan: 'later', late: 'um', tap: 'End voice chat', about: 'End voice chat is tapped while the reply is held; "um" comes back late' },
  // 4. Real words come back after the cutoff.
  words: { plan: 'later', late: 'Tell me more', about: '"Tell me more" comes back after the cutoff' },
  // 4b. The sound's words never come back; after the reply plays on, "Tell me more" is said over it.
  said: { plan: 'never', next: 'Tell me more', about: '"Tell me more" is said after the reply played on, the first transcript never comes' },
}
/** The scenarios a run takes: all, or those named in VOICE_SCENARIOS (comma separated). */
export const chosen = () => (globalThis.process?.env?.VOICE_SCENARIOS || Object.keys(SCENARIOS).join(',')).split(',').filter((name) => SCENARIOS[name])

/** The cutoff of the PR (HELD_UNDECIDED_MS), counted from the end of the sound's utterance (its 800 ms pause). */
export const CUTOFF_MS = 10_000
/** The recording's trailing quiet plus the pause that ends a turn, at most: the cutoff is waited for from say-end on. */
export const END_OF_TURN_MS = 800

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function runScenario(name, { probe, tap, picture, log }) {
  const scenario = SCENARIOS[name]
  const events = (from) => probe(`window.__probe.events.slice(${from})`)
  const phase = () => probe(`document.querySelector('[data-voice-state]')?.getAttribute('data-voice-state') ?? 'off'`)
  const until = async (what, ms, check, every = 100) => {
    const end = Date.now() + ms
    for (;;) {
      const found = await check()
      if (found) return found
      if (Date.now() > end) { log(`${what}: not within ${ms / 1000} s`); return null }
      await sleep(every)
    }
  }
  const start = await probe(`(window.__probe.reset(), window.__probe.set('long', 300), window.__probe.events.length)`)
  await probe('window.__probe.say()')
  const first = await until('the reply speaks', 30_000, async () => (await events(start)).find((event) => event.ev === 'playing'))
  if (!first) throw new Error(`${name}: the reply never spoke`)
  // Anything the sound's words start is answered briefly.
  await probe(`window.__probe.set('greeting')`)
  await sleep(1500)
  const sound = await probe(`(window.__probe.hear(${JSON.stringify(scenario.plan)}), window.__probe.events.length)`)
  await probe('window.__probe.say()')
  const ended = await until('the sound ends', 15_000, async () => (await events(sound)).find((event) => event.ev === 'say-end'))
  if (!ended) throw new Error(`${name}: the sound did not end`)
  await sleep(1200)
  await picture(`${name}-1-held`, `${scenario.about}: 1.2 s after the sound`)
  const cutoff = ended.t + END_OF_TURN_MS + CUTOFF_MS
  const now = () => probe('performance.now()')
  const playedOn = async () => {
    const mine = await events(sound)
    const hold = mine.find((event) => event.ev === 'pause' &&
      !mine.some((other) => other.ev === 'ended' && other.clip === event.clip && other.t >= event.t && other.t - event.t < 100))
    return hold && mine.find((event) => event.ev === 'playing' && event.clip === hold.clip && event.t > hold.t)
  }

  if (name === 'never') {
    await sleep(4000)
    await picture(`${name}-2-waiting`, `${scenario.about}: 5 s after the sound`)
    const resumed = await until('the reply plays on', cutoff + 5000 - (await now()), playedOn)
    if (resumed) { await sleep(1000); await picture(`${name}-3-played-on`, `${scenario.about}: 1 s after it played on`) }
    else await picture(`${name}-3-still-held`, `${scenario.about}: 15 s after the sound`)
  } else if (name === 'blank') {
    await sleep(3000)
    await picture(`${name}-2-after-words`, `${scenario.about}: 4 s after the sound`)
  } else if (name === 'end') {
    await sleep(800)
    await tap(scenario.tap)
    await sleep(1000)
    await picture(`${name}-2-ended`, `${scenario.about}: 1 s after the tap`)
    await sleep(Math.max(0, cutoff + 2000 - (await now())))
    await probe(`window.__probe.release(${JSON.stringify(scenario.late)})`)
    await sleep(4000)
    await picture(`${name}-3-after-cutoff`, `${scenario.about}: past the cutoff and the late words`)
  } else if (name === 'said') {
    const resumed = await until('the reply plays on', cutoff + 4000 - (await now()), playedOn)
    if (resumed) await sleep(1500)
    await picture(`${name}-2-before-words`, `${scenario.about}: just before the words are said`)
    const second = await probe(`(window.__probe.hear(${JSON.stringify(scenario.next)}), window.__probe.events.length)`)
    await probe('window.__probe.say()')
    await until('the words end', 15_000, async () => (await events(second)).find((event) => event.ev === 'say-end'))
    await sleep(2500)
    await picture(`${name}-3-after-words`, `${scenario.about}: 2.5 s after the words`)
  } else if (name === 'words') {
    const resumed = await until('the reply plays on', cutoff + 4000 - (await now()), playedOn)
    if (resumed) await sleep(1500)
    await picture(`${name}-2-before-words`, `${scenario.about}: just before the words come back`)
    await probe(`window.__probe.release(${JSON.stringify(scenario.late)})`)
    await sleep(2500)
    await picture(`${name}-3-after-words`, `${scenario.about}: 2.5 s after the words came back`)
  }
  // Settled: nothing plays and nothing changed the sound for 2.5 s (a transcript that never comes keeps the bar on
  // 'transcribing', so the phase does not tell).
  await until('voice chat settles', 40_000, async () => {
    const mine = (await events(sound)).filter((event) => ['playing', 'pause', 'ended', 'speak-request', 'speak-clips'].includes(event.ev))
    const playing = new Set()
    for (const event of mine) {
      if (event.ev === 'playing') playing.add(event.clip)
      if (event.ev === 'pause' || event.ev === 'ended') playing.delete(event.clip)
    }
    return playing.size === 0 && (await now()) - (mine.at(-1)?.t ?? 0) > 2500
  }, 300)
  log(`${name}: settled, phase ${await phase()}`)
  await picture(`${name}-4-end`, `${scenario.about}: the end`)
  return { name, start, sound }
}

const norm = (text) => text.replace(/\s+/g, ' ').trim()

/** One row of results for a scenario, from the probe's events from `start` (its question) on. */
export function scenarioRow(name, events, start, sound) {
  const all = events.slice(start)
  const after = events.slice(sound)
  const replyStart = all.find((event) => event.ev === 'reply-start' && event.case === 'long')
  const sayEnd = after.find((event) => event.ev === 'say-end')
  // The app asks for the sound's transcript the moment its utterance ends (voiceMic onEnd): the cutoff counts from there.
  const asked = after.find((event) => event.ev === 'transcript-asked')
  const utteranceEnd = asked?.t
  // A clip that ends also fires 'pause': a hold or a stop is a pause with no 'ended' of that clip right after it.
  const halt = (event) => event.ev === 'pause' &&
    !after.some((other) => other.ev === 'ended' && other.clip === event.clip && other.t >= event.t && other.t - event.t < 100)
  const hold = after.find(halt)
  const resume = hold && after.find((event) => event.ev === 'playing' && event.clip === hold.clip && event.t > hold.t)
  const tap = after.find((event) => event.ev === 'pointerdown' && event.label === 'End voice chat')
  const sent = after.filter((event) => event.ev === 'message-sent').map((event) => ({ text: event.text, msAfterUtterance: Math.round(event.t - utteranceEnd) }))
  // The long reply's own pieces: up to the next reply (one to the sound's words).
  const next = all.findIndex((event, index) => event.ev === 'reply-start' && index > all.indexOf(replyStart))
  const reply = next < 0 ? all : all.slice(0, next)
  const requests = reply.filter((event) => event.ev === 'speak-request').map((event) => event.text)
  const clips = new Map()
  for (const event of reply) {
    if (!['playing', 'pause', 'ended'].includes(event.ev)) continue
    const clip = clips.get(event.clip) ?? { clip: event.clip, plays: 0 }
    if (event.ev === 'playing') clip.plays++
    if (event.ev === 'ended') clip.ended = true
    clips.set(event.clip, clip)
  }
  const given = after.find((event) => event.ev === 'transcript-given')
  const asks = after.filter((event) => event.ev === 'transcript-asked')
  const stop = given && after.find((event) => halt(event) && event.t >= given.t)
  const resumeCall = hold && after.find((event) => event.ev === 'play-call' && event.again && event.clip === hold.clip && event.t > hold.t)
  return {
    scenario: name,
    soundMs: sayEnd ? Math.round(sayEnd.t - after.find((event) => event.ev === 'say-start').t) : null,
    heldMsAfterSoundStart: hold ? Math.round(hold.t - after.find((event) => event.ev === 'say-start').t) : null,
    pausedAtMs: hold?.at ?? null,
    playedOnMsAfterUtteranceEnd: resume ? Math.round(resume.t - utteranceEnd) : null,
    playedOnFromMs: resumeCall?.at ?? null,
    soundEndToUtteranceEndMs: sayEnd && asked ? Math.round(asked.t - sayEnd.t) : null,
    lateWordsMsAfterUtteranceEnd: given && given.t >= utteranceEnd ? Math.round(given.t - utteranceEnd) : null,
    lateWords: given?.text ?? null,
    stoppedMsAfterWords: stop ? Math.round(stop.t - given.t) : null,
    sentAfterSound: sent,
    secondUtteranceEndMsAfterFirst: asks[1] ? Math.round(asks[1].t - asks[0].t) : null,
    piecesSpoken: requests.length,
    spokenEqualsReply: replyStart ? norm(requests.join(' ')) === norm(replyStart.text) : null,
    piecesRepeated: requests.length !== new Set(requests).size,
    clips: clips.size,
    clipsPlayedToEnd: [...clips.values()].filter((clip) => clip.ended).length,
    tapMsAfterUtteranceEnd: tap ? Math.round(tap.t - utteranceEnd) : null,
    playedAfterTap: tap ? after.filter((event) => event.ev === 'playing' && event.t > tap.t).length : null,
    requestsAfterTap: tap ? after.filter((event) => event.ev === 'speak-request' && event.t > tap.t).length : null,
    phases: after.filter((event) => event.ev === 'phase').map((event) => `${Math.round(event.t - (utteranceEnd ?? event.t))}:${event.phase}`).join(' '),
  }
}
