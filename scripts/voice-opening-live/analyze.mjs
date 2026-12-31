// TEST ONLY (ci/voice-opening-live). Turns the probe's events (src/ui/dev/voiceProbe.ts) into one row per voice turn:
// onset (reply text on screen -> first sound), what was spoken against the reply, the gaps between clips, and, for a
// turn with a tap, whether the voice stopped and whether anything played after the tap. For ci/output-awake-live also
// when the looped quiet sound that keeps the output awake was on (`awake-on`, `awake-off`), and, per scenario of the
// `ends` mode, whether it went off at that turn's end.
/**
 * Whether the turn that began at `from` is over: the reply was written to its end, every piece asked of the computer
 * came back, no clip plays, and nothing happened to the sound for 2 s. Also run in the page (as its source).
 */
export function turnDone(events, from, now) {
  const mine = events.slice(from)
  if (!mine.some((event) => event.ev === 'reply-done') || !mine.some((event) => event.ev === 'playing')) return false
  const count = (name) => mine.filter((event) => event.ev === name).length
  if (count('speak-request') !== count('speak-clips') + count('speak-aborted') + count('speak-failed')) return false
  const playing = new Set()
  for (const event of mine) {
    if (event.ev === 'playing') playing.add(event.clip)
    if (event.ev === 'pause' || event.ev === 'ended') playing.delete(event.clip)
  }
  const sound = mine.filter((event) => ['play-call', 'playing', 'pause', 'ended', 'speak-request', 'speak-clips'].includes(event.ev))
  return playing.size === 0 && now - sound.at(-1).t > 2000
}

const norm = (text) => text.replace(/\s+/g, ' ').trim()

/** Each spell of the quiet sound: when it was switched on and off (undefined while still on). */
export function awakeSpells(events) {
  const spells = []
  for (const event of events) {
    if (event.ev === 'awake-on') spells.push({ awake: event.awake, on: event.t })
    if (event.ev === 'awake-off') {
      const spell = spells.findLast((entry) => entry.awake === event.awake && entry.off === undefined)
      if (spell) spell.off = event.t
    }
  }
  return spells
}

/** The spell that is on at `t`, or the first to come on within `after` ms of it. */
const spellAt = (spells, t, after = 0) => spells.find((spell) => spell.on <= t + after && (spell.off === undefined || spell.off >= t))

/** Clips of a slice of events: when each was asked to play, played, paused, resumed and ended. */
function clipsOf(slice) {
  const clips = new Map()
  for (const event of slice) {
    if (!['play-call', 'playing', 'pause', 'ended', 'resume-call'].includes(event.ev)) continue
    const clip = clips.get(event.clip) ?? { clip: event.clip, resumes: 0, ends: 0, starts: 0, holds: 0, plays: [] }
    if (event.ev === 'play-call') clip.call ??= event.t
    if (event.ev === 'playing') { clip.playing ??= event.t; clip.duration = event.duration; clip.starts++; clip.plays.push(event) }
    if (event.ev === 'pause') {
      clip.pause ??= event.t
      // A pause before the clip's end (an element also says pause as it ends).
      if (clip.duration !== undefined && event.at < clip.duration - 50) clip.holds++
    }
    if (event.ev === 'resume-call') { clip.resumes++; clip.resumedAt ??= event.t }
    if (event.ev === 'ended') { clip.ended ??= event.t; clip.ends++ }
    clips.set(event.clip, clip)
  }
  return clips
}

export function turnsOf(events) {
  const starts = events.map((event, index) => (event.ev === 'reply-start' ? index : -1)).filter((index) => index >= 0)
  return starts.map((from, n) => {
    const slice = events.slice(from, starts[n + 1] ?? events.length)
    const start = slice[0]
    const text = slice.find((event) => event.ev === 'text-visible')
    const firstWords = slice.find((event) => event.ev === 'reply-first-words')
    const requests = slice.filter((event) => event.ev === 'speak-request')
    const tap = slice.find((event) => event.ev === 'pointerdown' && /stop the voice/i.test(event.label ?? ''))
    const clips = clipsOf(slice)
    const played = [...clips.values()].filter((clip) => clip.playing !== undefined).sort((a, b) => a.playing - b.playing)
    const first = played.find((clip) => text && clip.playing >= text.t)
    // A clip that says playing, then again a moment later with hardly any of it played: it stalled as it began.
    const stalls = played.filter((clip) => clip.plays.length > 1 && clip.plays[1].at < 100 && !clip.resumes).map((clip) => Math.round(clip.plays[1].t - clip.plays[0].t))
    const flowing = first ? (first.plays.length > 1 && first.plays[1].at < 100 && !first.resumes ? first.plays[1].t : first.playing) : undefined
    const gaps = []
    for (let index = 1; index < played.length; index++) {
      const before = played[index - 1]
      const end = before.ended ?? before.pause
      if (end !== undefined) gaps.push(Math.round(played[index].playing - end))
    }
    const spoken = norm(requests.map((request) => request.text).join(' '))
    // The spell on as the reply began (it comes on as the words are sent, a moment before).
    const spell = spellAt(awakeSpells(events), start.t)
    const lastSound = Math.max(...played.map((clip) => clip.ended ?? clip.pause ?? clip.playing))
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
      resumes: played.reduce((sum, clip) => sum + clip.resumes, 0),
      startStallsMs: stalls,
      soundFlowingMs: flowing !== undefined && text ? Math.round(flowing - text.t) : null,
      // Each clip's time from first playing to ended, less its length.
      overrunMs: played.filter((clip) => clip.ended !== undefined).map((clip) => Math.round(clip.ended - clip.playing - clip.duration)),
      awakeOnBeforeReplyMs: spell ? Math.round(start.t - spell.on) : null,
      awakeOnBeforeSoundMs: spell && first ? Math.round(first.playing - spell.on) : null,
      awakeOffAfterLastSoundMs: spell?.off !== undefined && played.length ? Math.round(spell.off - lastSound) : null,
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
      soundFlowingMedianMs: median(mine.map((row) => row.soundFlowingMs)),
      clips: mine.reduce((sum, row) => sum + row.clips, 0),
      clipsStalledAtStart: mine.reduce((sum, row) => sum + row.startStallsMs.length, 0),
      stallMedianMs: median(mine.flatMap((row) => row.startStallsMs)),
      overrunMedianMs: median(mine.flatMap((row) => row.overrunMs)),
    }
  })
}

/**
 * The scenarios of the `ends` mode (a `scenario` note each, an `action` note where the driver tapped or made a sound):
 * when the quiet sound came on against the reply and its first sound, when it went off against how the turn ended, and
 * for each, what was spoken and whether any clip played twice or after the output was let go.
 */
export function endsOf(events) {
  const starts = events.map((event, index) => (event.ev === 'scenario' ? index : -1)).filter((index) => index >= 0)
  const spells = awakeSpells(events)
  return starts.map((from, n) => {
    const slice = events.slice(from, starts[n + 1] ?? events.length)
    const scenario = slice[0]
    const find = (name) => slice.find((event) => event.ev === name)
    const reply = find('reply-start')
    const action = find('action')
    const failed = find('speak-failed')
    const requests = slice.filter((event) => event.ev === 'speak-request')
    const played = [...clipsOf(slice).values()].filter((clip) => clip.playing !== undefined).sort((a, b) => a.playing - b.playing)
    const first = played[0]
    const lastEnd = played.length ? Math.max(...played.map((clip) => clip.ended ?? clip.pause ?? clip.playing)) : undefined
    // The turn's end: the driver's tap as the page got it, a failed read, or the last clip ending by itself.
    const tapped = action ? slice.find((event) => event.ev === 'pointerdown' && event.t >= action.t && event.label) : undefined
    const end = tapped?.t ?? failed?.t ?? lastEnd
    const mine = spells.filter((spell) => spell.on >= scenario.t || (spell.off ?? Infinity) >= scenario.t).filter((spell) => !starts[n + 1] || spell.on < events[starts[n + 1]].t)
    const spell = reply ? spellAt(mine, reply.t, 200) : mine[0]
    const spoken = norm(requests.map((request) => request.text).join(' '))
    return {
      scenario: scenario.name,
      action: action ? `${action.name} (tapped ${tapped?.label ?? 'nothing'})` : failed ? 'read failed' : 'none',
      failed: slice.find((event) => event.ev === 'scenario-failed')?.error ?? null,
      spells: mine.length,
      awakeOnBeforeReplyMs: spell && reply ? Math.round(reply.t - spell.on) : null,
      awakeOnBeforeSoundMs: spell && first ? Math.round(first.playing - spell.on) : null,
      awakeOffAfterEndMs: spell?.off !== undefined && end !== undefined ? Math.round(spell.off - end) : null,
      stillOnAtNextScenario: spell ? spell.off === undefined : null,
      clipsPlayedAfterOff: spell?.off !== undefined ? played.filter((clip) => clip.playing > spell.off || (clip.resumedAt ?? -Infinity) > spell.off).length : null,
      pieces: requests.map((request) => request.text),
      repeats: requests.length !== new Set(requests.map((request) => request.text)).size,
      spokenEqualsReply: reply ? spoken === norm(reply.text) : null,
      clips: played.length,
      clipStartsOnce: played.every((clip) => clip.call !== undefined && clip.ends <= 1),
      resumes: played.reduce((sum, clip) => sum + clip.resumes, 0),
      midClipPauses: played.reduce((sum, clip) => sum + clip.holds, 0),
      startStallsMs: played.filter((clip) => clip.plays.length > 1 && clip.plays[1].at < 100 && !clip.resumes).map((clip) => Math.round(clip.plays[1].t - clip.plays[0].t)),
      held: slice.some((event) => event.ev === 'say-start' && event.short),
      // From the first clip's audio arriving to its play: a held reply waits here, then plays it from its start.
      firstClipWaitedMs: first && find('speak-clips') ? Math.round(first.call - find('speak-clips').t) : null,
      transcript: find('transcript')?.text ?? null,
    }
  })
}
