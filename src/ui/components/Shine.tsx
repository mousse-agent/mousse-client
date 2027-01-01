import './shine.css'

/**
 * The bright band that sweeps the words of a line while it works: a second copy of them (`words`), lit, seen only
 * through a soft window that slides across. Both only slide (shine.css), so the compositor runs it: the page does
 * nothing for it at 60 or 120 frames a second. It goes last in the element that holds the words, over them, and only
 * the eye gets the copy.
 */
export function Shine({ words }: { words: string }) {
  return <span className="m-shine" data-words={words} aria-hidden />
}
