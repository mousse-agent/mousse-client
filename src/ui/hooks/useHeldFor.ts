import { useEffect, useState } from 'react'

/** Whether `on` has stayed true for `ms`: false again at once when it turns false. */
export function useHeldFor(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (!on) {
      setHeld(false)
      return
    }
    const timer = setTimeout(() => setHeld(true), ms)
    return () => clearTimeout(timer)
  }, [on, ms])
  return on && held
}
