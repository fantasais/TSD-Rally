import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { saveJson } from '../lib/storage'

/** Commit events to memory and storage together, without side effects in React updaters. */
export function useStoredState<T>(key: string, initialize: () => T): [T, Dispatch<SetStateAction<T>>] {
  const [state, render] = useState(initialize)
  const ref = useRef(state)
  const set = useCallback<Dispatch<SetStateAction<T>>>(update => {
    const next = typeof update === 'function' ? (update as (value: T) => T)(ref.current) : update
    ref.current = next
    saveJson(key, next)
    render(next)
  }, [key])
  useEffect(() => {
    const flush = () => { saveJson(key, ref.current) }
    flush()
    window.addEventListener('pagehide', flush)
    return () => { flush(); window.removeEventListener('pagehide', flush) }
  }, [key])
  return [state, set]
}
