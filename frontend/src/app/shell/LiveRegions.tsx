import { useEffect, useState } from 'react'
import { onAnnounce } from '@/shared/lib/a11y'

/** Живые области для `announce()` (shared/lib/a11y.ts). */
export function LiveRegions() {
  const [polite, setPolite] = useState('')
  const [assertive, setAssertive] = useState('')
  useEffect(
    () =>
      onAnnounce((message, politeness) => {
        const set = politeness === 'assertive' ? setAssertive : setPolite
        // Сброс и повторная запись — чтобы одинаковое сообщение прозвучало снова.
        set('')
        window.setTimeout(() => set(message), 30)
      }),
    [],
  )
  return (
    <>
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {polite}
      </div>
      <div aria-live="assertive" aria-atomic="true" className="sr-only">
        {assertive}
      </div>
    </>
  )
}
