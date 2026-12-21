/** Bound every engine operation and remove abort listeners on all exit paths. */
export function boundedJob<T>(promise: Promise<T>, signal: AbortSignal, timeoutMs: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    let finished = false
    const settle = (fn: () => void) => { if (finished) return; finished = true; clearTimeout(timer); signal.removeEventListener('abort', abort); fn() }
    const abort = () => settle(() => reject(signal.reason instanceof Error ? signal.reason : new DOMException('Import cancelled.', 'AbortError')))
    const timer = setTimeout(() => settle(() => reject(new Error(message))), timeoutMs)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    promise.then(value => settle(() => resolve(value)), error => settle(() => reject(error)))
  })
}
