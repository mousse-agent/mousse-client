// TEST ONLY (ci/voice-regression-live). Turns the probe's events into one row per voice turn, for the 0.5.3 / 0.5.4-rc.4 /
// main comparison: where the time goes from the end of the person's question to the reply's first sound, and every hold.
// A turn starts at the driver's `turn` mark (before the question is played into the stand-in microphone).

/** Whether the turn that began at `from` is over: the reply was written and heard to its end, noise stopped, 2 s quiet. */
export function regressTurnDone(events, from, now) {
  const mine = events.slice(from)
  if (!mine.some((event) => event.ev === 'reply-done') || !mine.some((event) => event.ev === 'playing')) return false
  const count = (name) => mine.filter((event) => event.ev === name).length
  if (count('speak-request') !== count('speak-clips') + count('speak-aborted')) return false
  if (count('noise-start') !== count('noise-end')) return false
  // Every message sent got its reply, written to its end (words sent over a reply get one after the agent thinks).
  if (count('message-sent') > count('reply-start') || count('reply-start') !== count('reply-done')) return false
  // Every transcription asked for came back, failed or was dropped (a slow one may outlast the reply).
  if (count('transcribe-start') !== count('transcript') + count('transcript-failed') + count('transcript-aborted')) return false
  const playing = new Set()
  for (const event of mine) {
    if (event.ev === 'playing') playing.add(event.clip)
    if (event.ev === 'pause' || event.ev === 'ended') playing.delete(event.clip)
  }
  const sound = mine.filter((event) => ['play-call', 'playing', 'pause', 'ended', 'speak-request', 'speak-clips', 'noise-end', 'unhold', 'decide', 'decide-late', 'transcript', 'transcript-failed', 'message-sent'].includes(event.ev))
  return playing.size === 0 && now - sound.at(-1).t > 2000
}

const round = (value) => (typeof value === 'number' ? Math.round(value) : null)

export function regressRows(events) {
  const starts = events.map((event, index) => (event.ev === 'turn' ? index : -1)).filter((index) => index >= 0)
  return starts.map((from, n) => {
    const slice = events.slice(from, starts[n + 1] ?? events.length)
    const turn = slice[0]
    const first = (name, after = -Infinity) => slice.find((event) => event.ev === name && event.t >= after)
    const sayEnd = first('say-end')
    const replyStart = first('reply-start')
    const text = first('text-visible')
    const reply = replyStart?.text ?? ''
    // Reply clips: those asked to play after the reply's text showed (0.5.3's spoken cues are marked apart).
    const clips = new Map()
    for (const event of slice) {
      if (!['play-call', 'playing', 'pause', 'ended'].includes(event.ev)) continue
      const clip = clips.get(event.clip) ?? { clip: event.clip, pauses: [] }
      if (event.ev === 'play-call') clip.call ??= event.t
      if (event.ev === 'playing') { clip.playing ??= event.t; clip.plays = [...(clip.plays ?? []), event.t] }
      if (event.ev === 'pause') clip.pauses.push(event.t)
      if (event.ev === 'ended') clip.ended ??= event.t
      clips.set(event.clip, clip)
    }
    // 0.5.3's spoken cues ("Hmm.", "One moment."): the clip asked to play right after each `cue-play` mark.
    const cueAt = slice.filter((event) => event.ev === 'cue-play').map((event) => event.t)
    const isCue = (clip) => cueAt.some((t) => clip.call !== undefined && clip.call >= t && clip.call - t < 400)
    const heard = [...clips.values()].filter((clip) => clip.playing !== undefined && text && clip.playing >= text.t).sort((a, b) => a.playing - b.playing)
    // A second reply (to words said over the first, sent) starts at its own reply-start: its clips are not the first reply's.
    const secondReply = slice.find((event) => event.ev === 'reply-start' && event !== replyStart)
    const allPlayed = heard.filter((clip) => !isCue(clip))
    const played = allPlayed.filter((clip) => !secondReply || clip.call < secondReply.t)
    const secondSound = secondReply && allPlayed.find((clip) => clip.call >= secondReply.t)
    const sound = played[0]
    const cueSound = heard.find(isCue)
    // Time a started clip spent paused before it played on (a hold over a reply that already spoke).
    let pausedMs = 0
    for (const clip of played) {
      for (const pause of clip.pauses) {
        const again = (clip.plays ?? []).find((t) => t > pause)
        if (again !== undefined) pausedMs += again - pause
      }
    }
    const holds = slice.filter((event) => event.ev === 'hold').map((hold, index, all) => {
      const next = all[index + 1]
      const unhold = slice.find((event) => event.ev === 'unhold' && event.t >= hold.t && (!next || event.t <= next.t))
      // A hold that no unhold ended: the reply it held was stopped (words sent) or ended.
      const stopped = !unhold && slice.find((event) => event.ev === 'message-sent' && event.t >= hold.t)
      return {
        at: round(text ? hold.t - text.t : null),
        why: hold.why ?? (hold.sounding && !hold.played ? 'sounding' : hold.speaking ? 'speaking' : hold.maybeSpeech ? 'maybe-speech' : 'utterance'),
        phase: hold.phase, clips: hold.clips,
        ms: round(unhold ? unhold.t - hold.t : stopped ? stopped.t - hold.t : null),
        release: unhold?.why ?? (stopped ? 'stopped-words-sent' : null),
      }
    })
    // When the reply's voice sounded: every clip's playing to its pause or end.
    const sounding = []
    const open = new Map()
    for (const event of slice) {
      if (event.ev === 'playing') open.set(event.clip, event.t)
      if ((event.ev === 'pause' || event.ev === 'ended') && open.has(event.clip)) { sounding.push([open.get(event.clip), event.t]); open.delete(event.clip) }
    }
    for (const [clip, from] of open) sounding.push([from, slice.at(-1).t])
    // Each clip paused and later played on: where it paused and where it played on from, in the clip (`at`, ms).
    const resumes = []
    const pausedAt = new Map()
    for (const event of slice) {
      if (event.ev === 'pause' && event.at !== undefined) pausedAt.set(event.clip, event)
      if (event.ev === 'ended') pausedAt.delete(event.clip)
      if (event.ev === 'playing' && pausedAt.has(event.clip)) {
        const pause = pausedAt.get(event.clip)
        pausedAt.delete(event.clip)
        resumes.push({ clip: event.clip, pausedAtMs: pause.at, resumedAtMs: event.at ?? null, pausedForMs: round(event.t - pause.t) })
      }
    }
    const firstReplyMs = round(sounding.filter(([from]) => !secondReply || from < secondReply.t).reduce((sum, [a, b]) => sum + (b - a), 0))
    const overlap = (spans) => round(spans.reduce((sum, [a, b]) => sum + sounding.reduce((inner, [c, d]) => inner + Math.max(0, Math.min(b, d) - Math.max(a, c)), 0), 0))
    // The person speaking: the speech played into the microphone, and the turns voice chat took for speech (person-start/end).
    const spoken = slice.filter((event) => event.ev === 'noise-start' && event.kind === 'speech').map((start) => [start.t, slice.find((event) => event.ev === 'noise-end' && event.t >= start.t)?.t ?? start.t + start.ms])
    const confirmed = slice.filter((event) => event.ev === 'person-start').map((start) => [start.t, slice.find((event) => event.ev === 'person-end' && event.t >= start.t)?.t ?? slice.at(-1).t])
    const sent = slice.filter((event) => event.ev === 'message-sent').map((event) => event.text)
    const requests = slice.filter((event) => event.ev === 'speak-request' && reply.includes(event.text.trim()))
    const waitOn = first('wait-sound')
    const waitOff = slice.find((event) => event.ev === 'wait-sound' && event.on === false)
    const longtasks = slice.filter((event) => event.ev === 'longtask')
    const noise = first('noise-start')
    return {
      label: turn.label,
      reply: replyStart?.case ?? null,
      noise: turn.noise ?? null,
      // The four parts of the wait, in ms.
      speechEndToSentMs: round(sayEnd && replyStart ? replyStart.t - sayEnd.t : null),
      thinkMs: round(replyStart && text ? text.t - replyStart.t : null),
      textToSoundMs: round(sound && text ? sound.playing - text.t : null),
      speechEndToSoundMs: round(sound && sayEnd ? sound.playing - sayEnd.t : null),
      firstPieceChars: requests[0]?.text.length ?? null,
      pieces: requests.length,
      pausedAfterStartMs: round(pausedMs),
      holds,
      decides: slice.filter((event) => event.ev === 'decide' || event.ev === 'decide-late').map((event) => `${event.ev === 'decide-late' ? 'late:' : ''}${event.outcome}`),
      // Messages sent after the question itself.
      sentAfter: sent.slice(1),
      resumes,
      // The person stopped speaking (the speech played into the microphone ended): how soon the reply sounded after.
      soundAfterSpeechEndMs: (() => {
        const end = spoken.length ? spoken.at(-1)[1] : null
        const after = end === null ? undefined : slice.find((event) => event.ev === 'playing' && event.t >= end)
        return after ? round(after.t - end) : null
      })(),
      // How long the first reply sounded in all, and, once words said over it were sent, how soon their answer sounded.
      firstReplySoundedMs: firstReplyMs,
      sentToAnswerSoundMs: round(secondSound && secondReply ? secondSound.playing - secondReply.t : null),
      overSpeechMs: spoken.length ? overlap(spoken) : null,
      overConfirmedMs: confirmed.length ? overlap(confirmed) : null,
      transcriptFailed: slice.some((event) => event.ev === 'transcript-failed'),
      transcripts: slice.filter((event) => event.ev === 'transcript').map((event) => event.text),
      noiseFromText: round(noise && text ? noise.t - text.t : null),
      waitSoundOnMs: round(waitOn && sayEnd ? waitOn.t - sayEnd.t : null),
      waitSoundOffToSoundMs: round(waitOff && sound ? sound.playing - waitOff.t : null),
      cuePlayed: slice.some((event) => event.ev === 'cue-play'),
      // A spoken cue's sound after the reply's text showed, before the reply's own (0.5.3).
      textToCueSoundMs: round(cueSound && text && (!sound || cueSound.playing < sound.playing) ? cueSound.playing - text.t : null),
      longtasks: longtasks.length,
      longtaskMaxMs: Math.max(0, ...longtasks.map((event) => event.ms)),
      spokenEqualsReply: requests.map((event) => event.text.trim()).join(' ').replace(/\s+/g, ' ') === reply.replace(/\s+/g, ' ').trim(),
    }
  })
}

const median = (values) => {
  const sorted = values.filter((value) => typeof value === 'number').sort((a, b) => a - b)
  if (!sorted.length) return null
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2)
}

/** Medians by condition (label kind, reply, noise). */
export function regressSummary(rows) {
  const key = (row) => `${row.label === 'warm' ? 'warm' : row.label}|${row.reply}|${row.noise ?? 'quiet'}`
  const groups = new Map()
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row])
  return [...groups].map(([name, mine]) => ({
    condition: name,
    n: mine.length,
    textToSoundMs: median(mine.map((row) => row.textToSoundMs)),
    textToSoundAll: mine.map((row) => row.textToSoundMs),
    speechEndToSoundMs: median(mine.map((row) => row.speechEndToSoundMs)),
    speechEndToSentMs: median(mine.map((row) => row.speechEndToSentMs)),
    pausedAfterStartMs: median(mine.map((row) => row.pausedAfterStartMs)),
    turnsHeld: mine.filter((row) => row.holds.length).length,
    holdMsAll: mine.flatMap((row) => row.holds.map((hold) => hold.ms)),
  }))
}
