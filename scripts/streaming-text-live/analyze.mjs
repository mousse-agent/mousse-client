// TEST ONLY (ci/streaming-text-live). The probe's events of one reply (src/ui/dev/streamProbe.ts) as numbers: for each
// word, how long after it reached the thread screen the page first showed it (or a later word), and the longest time
// the page showed no new words while they kept coming.
const quantile = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : null)
const round = (value) => (value === null ? null : Math.round(value))

export function summary(events) {
  const arrive = events.filter((event) => event.ev === 'arrive')
  const shown = events.filter((event) => event.ev === 'shown')
  const done = events.find((event) => event.ev === 'done')
  const lags = []
  let missing = 0
  for (const word of arrive) {
    const seen = shown.find((event) => event.n >= word.n && event.t >= word.t - 1)
    if (seen) lags.push(seen.t - word.t)
    else missing += 1
  }
  lags.sort((a, b) => a - b)
  // While words kept coming (from the first arrival to the last), the longest time the page showed nothing new.
  const end = arrive.at(-1)?.t ?? 0
  let freeze = 0
  let last = arrive[0]?.t ?? 0
  for (const event of shown) {
    if (event.t > end) break
    freeze = Math.max(freeze, event.t - last)
    last = event.t
  }
  freeze = Math.max(freeze, end - last)
  return {
    words: arrive.at(-1)?.n ?? 0,
    arrivals: arrive.length,
    draws: shown.filter((event) => event.t <= end).length,
    drawsAfterLastWord: shown.filter((event) => event.t > end).length,
    lagMedianMs: round(quantile(lags, 0.5)),
    lagP95Ms: round(quantile(lags, 0.95)),
    lagMaxMs: round(lags.at(-1) ?? null),
    longestFreezeMs: round(freeze),
    lastWordShownAfterMs: round((shown.at(-1)?.t ?? 0) - end),
    neverShown: missing,
    streamMs: round(end - (arrive[0]?.t ?? end)),
    finished: !!done,
  }
}
