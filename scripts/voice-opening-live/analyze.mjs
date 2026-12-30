// TEST ONLY (ci/voice-opening-live). Turns the probe's events (src/ui/dev/voiceProbe.ts) into one row per voice turn:
// onset (reply text on screen -> first sound), what was spoken against the reply, the gaps between clips, and, for a
// turn with a tap, whether the voice stopped and whether anything played after the tap.
/**
 * Whether the turn that began at `from` is over: the reply was written to its end, every piece asked of the computer
 * came back, no clip plays, and nothing happened to the sound for 2 s. Also run in the page (as its source).
 */
export function turnDone(events, from, now) {
  const mine = events.slice(from)
  if (!mine.some((event) => event.ev === 'reply-done') || !mine.some((event) => event.ev === 'playing')) return false
  const count = (name) => mine.filter((event) => event.ev === name).length
  if (count('speak-request') !== count('speak-clips') + count('speak-aborted')) return false
  const playing = new Set()
  for (const event of mine) {
    if (event.ev === 'playing') playing.add(event.clip)
    if (event.ev === 'pause' || event.ev === 'ended') playing.delete(event.clip)
  }
  const sound = mine.filter((event) => ['play-call', 'playing', 'pause', 'ended', 'speak-request', 'speak-clips'].includes(event.ev))
  return playing.size === 0 && now - sound.at(-1).t > 2000
}

const norm = (text) => text.replace(/\s+/g, ' ').trim()

export function turnsOf(events) {
  const starts = events.map((event, index) => (event.ev === 'reply-start' ? index : -1)).filter((index) => index >= 0)
  return starts.map((from, n) => {
    const slice = events.slice(from, starts[n + 1] ?? events.length)
    const start = slice[0]
    const text = slice.find((event) => event.ev === 'text-visible')
    const firstWords = slice.find((event) => event.ev === 'reply-first-words')
    const requests = slice.filter((event) => event.ev === 'speak-request')
    const tap = slice.find((event) => event.ev === 'pointerdown' && /stop the voice/i.test(event.label ?? ''))
    const clips = new Map()
    for (const event of slice) {
      if (!['play-call', 'playing', 'pause', 'ended'].includes(event.ev)) continue
      const clip = clips.get(event.clip) ?? { clip: event.clip }
      if (event.ev === 'play-call') clip.call ??= event.t
      if (event.ev === 'playing') { clip.playing ??= event.t; clip.duration = event.duration }
      if (event.ev === 'pause') clip.pause ??= event.t
      if (event.ev === 'ended') clip.ended ??= event.t
      clips.set(event.clip, clip)
    }
    const played = [...clips.values()].filter((clip) => clip.playing !== undefined).sort((a, b) => a.playing - b.playing)
    const first = played.find((clip) => text && clip.playing >= text.t)
    const gaps = []
    for (let index = 1; index < played.length; index++) {
      const before = played[index - 1]
      const end = before.ended ?? before.pause
      if (end !== undefined) gaps.push(Math.round(played[index].playing - end))
    }
    const spoken = norm(requests.map((request) => request.text).join(' '))
    const row = {
      case: start.case,
      textVisible: text?.t,
      onsetMs: first && text ? Math.round(first.playing - text.t) : null,
      firstWordsToSoundMs: first && firstWords ? Math.round(first.playing - firstWords.t) : null,
      firstPiece: requests[0]?.text ?? null,
      pieces: requests.length,
      spokenEqualsReply: spoken === norm(start.text),
      repeats: requests.length !== new Set(requests.map((request) => request.text)).size,
      clips: played.length,
      gapsMs: gaps,
      // Clips that played for less than they last, other than one cut by a tap.
      clipsCutShort: played.filter((clip) => clip.ended === undefined && !(tap && clip.pause >= tap.t)).map((clip) => clip.clip),
    }
    if (tap) {
      const cut = played.find((clip) => clip.playing <= tap.t && (clip.pause ?? clip.ended ?? Infinity) >= tap.t)
      Object.assign(row, {
        tapAfterSoundMs: first ? Math.round(tap.t - first.playing) : null,
        tapInClip: cut ? played.indexOf(cut) + 1 : null,
        voiceStoppedMs: cut?.pause !== undefined ? Math.round(cut.pause - tap.t) : null,
        playedAfterTap: played.filter((clip) => clip.playing > tap.t).length,
        requestsAfterTap: requests.filter((request) => request.t > tap.t).length,
        spokenEqualsReply: undefined,
      })
    }
    return row
  })
}

const median = (values) => {
  const sorted = values.filter((value) => typeof value === 'number').sort((a, b) => a - b)
  if (!sorted.length) return null
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2)
}

export function summary(rows) {
  const cases = [...new Set(rows.map((row) => row.case))]
  return cases.map((name) => {
    const mine = rows.filter((row) => row.case === name && row.tapAfterSoundMs === undefined)
    const onsets = mine.map((row) => row.onsetMs)
    return {
      case: name,
      n: mine.length,
      onsetMedianMs: median(onsets),
      onsetMinMs: Math.min(...onsets.filter((value) => value !== null)),
      onsetMaxMs: Math.max(...onsets.filter((value) => value !== null)),
      firstPiece: mine[0]?.firstPiece,
      allSpokenEqualReply: mine.every((row) => row.spokenEqualsReply),
      anyRepeats: mine.some((row) => row.repeats),
      maxGapMs: Math.max(0, ...mine.flatMap((row) => row.gapsMs)),
    }
  })
}
