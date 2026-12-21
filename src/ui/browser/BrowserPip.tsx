// The Browser screen's picture-in-picture (Android): an item in the ⋮ menu that shrinks the app to a floating window of
// the live page, and the same on leaving the app (Home, another app) while a live page shows. While in PiP the screen
// shows only the page. No input is possible there; a held control stays as it was taken (one taken with the switch has
// no idle time) until the window leaves the screen.
import { useEffect, useState } from 'react'
import { pipSupported, setAutoPip, useInPictureInPicture, type PipAspect } from '../lib/pictureInPicture'

export { useInPictureInPicture }

/** Whether the phone can show picture-in-picture: false until it is known, and always off Android. */
export function usePipSupported(): boolean {
  const [supported, setSupported] = useState(false)
  useEffect(() => {
    let current = true
    void pipSupported().then((value) => { if (current) setSupported(value) })
    return () => { current = false }
  }, [])
  return supported
}

/** Leaving the app shrinks it into PiP by itself while `live` (a live page shows), and no longer once not or unmounted. */
export function useAutoPip(supported: boolean, live: boolean, aspect: PipAspect | undefined): void {
  const width = aspect?.width ?? 0
  const height = aspect?.height ?? 0
  const on = supported && live
  useEffect(() => {
    if (!on) return undefined
    void setAutoPip(true, width > 0 && height > 0 ? { width, height } : undefined)
    return () => { void setAutoPip(false) }
  }, [on, width, height])
}
