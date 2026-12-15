import { useId, useState, useSyncExternalStore } from 'react'
import { checkPlusAddress, DEFAULT_PLUS_URL, plusAddress, setPlusAddress, subscribePlusAddress } from '../../plus/plusAddress'
import { Globe } from './icons'

/**
 * Advanced › Mousse Plus address: empty means the hosted service. Kept when the field loses focus (or on Enter);
 * a change counts from the next sign-in.
 */
export function PlusAddressField({ hint = 'For testing. Leave empty to use Mousse Plus.' }: { hint?: string }) {
  const saved = useSyncExternalStore(subscribePlusAddress, plusAddress, plusAddress)
  const [text, setText] = useState(saved)
  const [error, setError] = useState<string>()
  const id = useId()

  function save() {
    const checked = checkPlusAddress(text)
    if (!checked.ok) {
      setError(checked.error)
      return
    }
    setError(undefined)
    setText(checked.address)
    if (checked.address !== saved) setPlusAddress(checked.address)
  }

  return (
    <div className="m-plus-address">
      <label className="m-plus-address__label" htmlFor={id}>Mousse Plus address</label>
      <span className="m-input-wrap">
        <Globe size={17} />
        <input
          id={id}
          className="m-input"
          type="url"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder={DEFAULT_PLUS_URL}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-note`}
          value={text}
          onChange={(event) => { setText(event.target.value); setError(undefined) }}
          onBlur={save}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); save() } }}
        />
      </span>
      <span id={`${id}-note`} className={error ? 'm-plus-address__error' : 'm-plus-address__hint'} role={error ? 'alert' : undefined}>{error ?? hint}</span>
    </div>
  )
}
