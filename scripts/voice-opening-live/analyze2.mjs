// TEST ONLY (ci/voice-opening-live). The probe's events (src/ui/dev/voiceProbe.ts) as one row per voice turn, for a
// build that plays whole clips in <audio> elements (base) and one that plays pieces through Web Audio (the draft).
// - onset: the reply's first words on screen -> first sound. Web Audio: `rendered` is when the tap saw it in the graph,
//   `heard` adds the output's latency (getOutputTimestamp). <audio>: the `playing` event (its output latency is not
//   exposed).
// - continuity: the speech asked for joined against the reply; the sound's regions and the silences between them.
// - stalls: <audio> clips that took longer to play than they last, or said waiting/stalled; Web Audio sources started
//   late, silences inside sound, clicks.
// - hold and resume: where each held sound stopped and where it went on.
const norm = (text) => text.replace(/\s+/g, ' ').trim()
const MEDIA = ['playing', 'pause', 'ended']

/** Whether the turn begun at `from` is over: replied, every request settled, no sound, nothing for 2.5 s. Also run in the page. */
export function turnDone2(events, from, now) {
  const mine = events.slice(from)
  if (!mine.some((e) => e.ev === 'reply-done')) return false
  const count = (name) => mine.filter((e) => e.ev === name).length
  if (count('speak-request') !== count('speak-done') + count('speak-aborted') + count('speak-failed')) return false
  const playing = new Set()
  let sounding = false
  for (const e of mine) {
    if (e.focus) continue
    if (e.ev === 'playing') playing.add(e.clip)
    if (e.ev === 'pause' || e.ev === 'ended') playing.delete(e.clip)
    if (e.ev === 'tap-sound-on') sounding = true
    if (e.ev === 'tap-sound-off') sounding = false
  }
  const last = mine.filter((e) => !['text-visible', 'reply-first-words'].includes(e.ev)).at(-1)
  return playing.size === 0 && !sounding && now - last.t > 2500
}

export function turnsOf2(events) {
  const starts = events.map((e, i) => (e.ev === 'reply-start' ? i : -1)).filter((i) => i >= 0)
  return starts.map((from, n) => {
    const slice = events.slice(from, starts[n + 1] ?? events.length)
    const start = slice[0]
    const text = slice.find((e) => e.ev === 'text-visible')
    const done = slice.find((e) => e.ev === 'reply-done')
    const requests = slice.filter((e) => e.ev === 'speak-request')
    const taps = slice.filter((e) => e.ev === 'pointerdown' && e.label)
    // Web Audio
    const ons = slice.filter((e) => e.ev === 'tap-sound-on')
    const offs = slice.filter((e) => e.ev === 'tap-sound-off')
    const web = ons.length > 0
    const firstOn = ons.find((e) => text && e.t >= text.t)
    // <audio> (not the focus holder)
    const clips = new Map()
    for (const e of slice) {
      if (e.focus || !(MEDIA.includes(e.ev) || e.ev === 'waiting' || e.ev === 'stalled')) continue
      const c = clips.get(e.clip) ?? { clip: e.clip, waits: 0 }
      if (e.ev === 'playing') { c.playing ??= e.t; c.duration = e.duration; c.at0 ??= e.at }
      if (e.ev === 'pause') { (c.pauses ??= []).push({ t: e.t, at: e.at }) }
      if (e.ev === 'ended') c.ended ??= e.t
      // Before its first sound an element always says waiting: only one after it counts.
      if ((e.ev === 'waiting' || e.ev === 'stalled') && c.playing !== undefined) c.waits++
      clips.set(e.clip, c)
    }
    const played = [...clips.values()].filter((c) => c.playing !== undefined).sort((a, b) => a.playing - b.playing)
    const firstPlaying = played.find((c) => text && c.playing >= text.t)
    const row = {
      case: start.case,
      player: web ? 'web' : played.length ? 'audio' : 'none',
      onsetMs: null,
      heardMs: null,
      soundBeforeTextDone: null,
      pieces: requests.length,
      spokenEqualsReply: norm(requests.map((r) => r.text).join(' ')) === norm(start.text),
      repeats: requests.length !== new Set(requests.map((r) => r.text)).size,
      gapsMs: [],
      clicks: slice.filter((e) => e.ev === 'tap-click').length,
      lateStarts: slice.filter((e) => e.ev === 'source-start' && e.when > 0 && e.when < e.currentTime - 0.001).length,
      // Back-to-back seams: each source against where the one before really began (its `when`, or the clock reading at
      // its start() when that was later) plus its length. Pauses of 150 ms or more are meant, and left out.
      seamGapsMs: (() => {
        const srcs = slice.filter((e) => e.ev === 'source-start')
        const out = []
        for (let i = 1; i < srcs.length; i++) {
          const prev = srcs[i - 1]
          const end = Math.max(prev.when, prev.currentTime) + prev.length - prev.offset
          const gap = (srcs[i].when - end) * 1000
          if (gap < 150 && gap > -300) out.push(Math.round(gap))
        }
        return out
      })(),
      // Silences of 3 ms to 150 ms the tap heard between sounds (meant pauses are longer).
      tapShortGapsMs: slice.filter((e) => e.ev === 'tap-sound-on' && !e.first && e.quietMs < 150).map((e) => Math.round(e.quietMs)),
      // How far ahead of the context's clock the reply's first source was put (negative: in the past).
      firstLeadMs: (() => { const x = slice.find((e) => e.ev === 'source-start'); return x ? Math.round((x.when - x.currentTime) * 1000) : null })(),
      stalls: 0,
      focusEvents: slice.filter((e) => e.focus && e.ev !== 'play-call').map((e) => e.ev),
      failed: slice.some((e) => e.ev === 'speak-failed'),
      taps: taps.map((e) => e.label),
    }
    if (web && firstOn && text) {
      row.onsetMs = Math.round(firstOn.t - text.t)
      row.heardMs = firstOn.heard === null ? null : Math.round(firstOn.heard - text.t)
      row.soundBeforeTextDone = done ? firstOn.t < done.t : null
      row.gapsMs = ons.filter((e) => !e.first && e.t > firstOn.t).map((e) => Math.round(e.quietMs))
      row.regions = ons.filter((e) => e.t >= firstOn.t).length
      row.outputLatencyMs = firstOn.outputLatency
    } else if (firstPlaying && text) {
      row.onsetMs = Math.round(firstPlaying.playing - text.t)
      row.soundBeforeTextDone = done ? firstPlaying.playing < done.t : null
      for (let i = 1; i < played.length; i++) if (played[i - 1].ended) row.gapsMs.push(Math.round(played[i].playing - played[i - 1].ended))
      // A clip that took 150 ms longer to play than it lasts, unpaused, or that said waiting/stalled, stalled.
      row.stalls = played.filter((c) => c.waits > 0 || (c.ended && !c.pauses && c.ended - c.playing > c.duration + 150)).length
      row.regions = played.length
    }
    // Hold and resume: Web Audio, from the sources stopped and started again on the same buffer.
    const startsByBuffer = new Map()
    for (const e of slice) if (e.ev === 'source-start') (startsByBuffer.get(e.buffer) ?? startsByBuffer.set(e.buffer, []).get(e.buffer)).push(e)
    const resumes = []
    for (const e of slice.filter((x) => x.ev === 'source-stop')) {
      const begun = slice.find((x) => x.ev === 'source-start' && x.source === e.source)
      if (!begun) continue
      const playedS = e.currentTime - begun.when
      if (playedS <= 0 || playedS >= begun.length - begun.offset) continue
      const stoppedAt = begun.offset + playedS
      const again = (startsByBuffer.get(begun.buffer) ?? []).filter((x) => x.t > e.t)
      // Where the sound really stopped: the tap's last loud sample after the stop, on the context's clock.
      const off = slice.find((x) => x.ev === 'tap-sound-off' && x.t >= e.t)
      const renderedS = off ? off.time - begun.when + begun.offset : null
      resumes.push({ stoppedAtMs: Math.round(stoppedAt * 1000), renderedToMs: renderedS === null ? null : Math.round(renderedS * 1000), resumedAtMs: again.map((x) => Math.round(x.offset * 1000)), driftMs: again.length ? Math.round((again[0].offset - stoppedAt) * 1000) : null, driftRenderedMs: again.length && renderedS !== null ? Math.round((again[0].offset - renderedS) * 1000) : null, pausedMs: again.length ? Math.round((again[0].t - e.t)) : null })
    }
    // Hold and resume: <audio>, from pause and playing again on the same element.
    for (const c of played) for (const pause of c.pauses ?? []) {
      const again = slice.find((x) => x.ev === 'playing' && x.clip === c.clip && x.t > pause.t)
      if (!again || (c.ended && pause.t >= c.ended)) continue
      resumes.push({ stoppedAtMs: pause.at, resumedAtMs: [again.at], driftMs: again.at - pause.at, pausedMs: Math.round(again.t - pause.t) })
    }
    if (resumes.length) row.resumes = resumes
    if (taps.length) {
      const tap = taps[0]
      const after = web ? ons.filter((e) => e.t > tap.t + 50) : played.filter((c) => c.playing > tap.t + 50)
      const stoppedOff = web ? offs.find((e) => e.t > tap.t) : null
      Object.assign(row, { tapAfterSoundMs: firstOn ? Math.round(tap.t - firstOn.t) : firstPlaying ? Math.round(tap.t - firstPlaying.playing) : null, soundAfterTap: after.length, soundOffAfterTapMs: stoppedOff ? Math.round(stoppedOff.t - tap.t) : null })
    }
    return row
  })
}

const median = (values) => { const s = values.filter((v) => typeof v === 'number').sort((a, b) => a - b); if (!s.length) return null; const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2) }
export function summary2(rows) {
  return [...new Set(rows.map((r) => r.case))].map((name) => {
    const mine = rows.filter((r) => r.case === name && !r.taps.length && !r.failed && !r.resumes)
    return { case: name, n: mine.length, onsetMedianMs: median(mine.map((r) => r.onsetMs)), onsets: mine.map((r) => r.onsetMs), heardMedianMs: median(mine.map((r) => r.heardMs)), allSpokenEqualReply: mine.every((r) => r.spokenEqualsReply), anyRepeats: mine.some((r) => r.repeats), clicks: mine.reduce((s, r) => s + r.clicks, 0), lateStarts: mine.reduce((s, r) => s + r.lateStarts, 0), stalls: mine.reduce((s, r) => s + r.stalls, 0), gaps: mine.map((r) => r.gapsMs) }
  })
}
