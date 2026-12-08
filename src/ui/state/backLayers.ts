// What Back closes first. Anything drawn over the page (a sheet, a step inside a sheet, a menu, the image viewer)
// registers here while it is open; Android's back, Escape and the router ask `closeTopLayer` before they leave the
// page, so Back only ever closes the top-most layer. A layer that cannot close now (a sheet waiting on a computer)
// still takes the press, so Back never navigates away underneath it.
import { useEffect, useRef } from 'react'

interface Layer {
  id: number
  close: (() => void) | null
}

let layers: Layer[] = []
let nextId = 1

/** Adds a layer on top; returns its removal. `close` null means it takes Back without closing. */
export function pushBackLayer(close: (() => void) | null): () => void {
  const layer: Layer = { id: nextId++, close }
  layers = [...layers, layer]
  return () => { layers = layers.filter((item) => item !== layer) }
}

/** Closes the top-most layer; false when none is open (then Back may navigate). */
export function closeTopLayer(): boolean {
  const top = layers[layers.length - 1]
  if (!top) return false
  top.close?.()
  return true
}

export function openLayerCount(): number {
  return layers.length
}

/** Whether `id`'s layer is the top-most one. */
function isTop(id: number): boolean {
  return layers[layers.length - 1]?.id === id
}

/** Forgets every layer, for tests. */
export function resetBackLayers(): void {
  layers = []
}

/**
 * Registers a layer while `open`. `close` runs when Back reaches it; pass `dismissible: false` to swallow Back
 * without closing. Layers opened later (a sheet inside a sheet) sit above it. Returns whether it is on top, for
 * handlers such as Escape that should only act on the top layer.
 */
export function useBackLayer(open: boolean, close: () => void, dismissible = true): () => boolean {
  const latest = useRef(close)
  latest.current = close
  const id = useRef(0)
  useEffect(() => {
    if (!open) return undefined
    const remove = pushBackLayer(dismissible ? () => latest.current() : null)
    id.current = layers[layers.length - 1]!.id
    return () => { remove(); id.current = 0 }
  }, [open, dismissible])
  return () => id.current !== 0 && isTop(id.current)
}
