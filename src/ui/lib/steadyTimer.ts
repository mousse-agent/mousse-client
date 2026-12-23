// A repeating timer that keeps its pace while the app is off screen. A hidden page's own timers slow down to one a
// second, then one a minute (Chromium, after 30 and 60 quiet seconds); a worker's do not. Where there are no workers it
// is a plain timer.

const SOURCE = 'let t;onmessage=(e)=>{clearInterval(t);if(e.data>0)t=setInterval(()=>postMessage(0),e.data)}'

/** Calls `tick` every `ms`, also while the page is hidden. Returns the stop. */
export function steadyInterval(tick: () => void, ms: number): () => void {
  let worker: Worker | undefined
  let url: string | undefined
  let plain: ReturnType<typeof setInterval> | undefined
  let stopped = false
  const usePlain = () => {
    worker?.terminate()
    worker = undefined
    if (!stopped) plain ??= setInterval(tick, ms)
  }
  try {
    if (typeof Worker === 'undefined') throw new Error('no workers')
    url = URL.createObjectURL(new Blob([SOURCE], { type: 'text/javascript' }))
    worker = new Worker(url)
    // A tick already on its way when the timer stops is dropped.
    worker.onmessage = () => { if (!stopped) tick() }
    worker.onerror = usePlain
    worker.postMessage(ms)
  } catch {
    usePlain()
  }
  return () => {
    stopped = true
    worker?.terminate()
    if (url) URL.revokeObjectURL(url)
    clearInterval(plain)
  }
}
