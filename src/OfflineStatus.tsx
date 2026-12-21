import { useEffect, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'

export default function OfflineStatus({ active, quiet = false }: { active: boolean; quiet?: boolean }) {
  const [ready, setReady] = useState(false)
  const [error, setError] = useState(false)
  const { needRefresh: [needRefresh], updateServiceWorker } = useRegisterSW({
    onRegisterError() { setError(true) }
  })
  useEffect(() => {
    let cancelled = false
    let finished = false
    let timer: number | undefined
    if (!('serviceWorker' in navigator)) return
    const check = async () => {
      if (cancelled || finished) return
      const registration = await navigator.serviceWorker.getRegistration()
      if (!registration?.active || registration.active.state !== 'activated' || !navigator.serviceWorker.controller) return
      // The active worker is only installed after its precache succeeds. Confirm
      // the large OCR resources are present too, rather than promising offline use early.
      const required = ['/index.html', '/ocr/worker.min.js', '/ocr/lang/eng.traineddata.gz', '/ocr/core/tesseract-core-simd-lstm.wasm.js']
      const keys = await caches.keys()
      const requests = (await Promise.all(keys.map(async key => (await caches.open(key)).keys()))).flat()
      if (!cancelled && required.every(path => requests.some(request => new URL(request.url).pathname === path))) {
        finished = true
        window.clearInterval(timer)
        setReady(true)
      }
    }
    const refresh = () => { void check().catch(() => { if (!cancelled) setError(true) }) }
    navigator.serviceWorker.addEventListener('controllerchange', refresh)
    // controllerchange may fire while the worker is still activating. Recheck
    // briefly until activation and precache verification have both completed.
    timer = window.setInterval(refresh, 1000)
    void navigator.serviceWorker.ready.then(refresh).catch(() => { if (!cancelled) setError(true) })
    refresh()
    return () => { cancelled = true; window.clearInterval(timer); navigator.serviceWorker.removeEventListener('controllerchange', refresh) }
  }, [])
  if (quiet && ready && !needRefresh) return null
  return <div className="offline-status" role="status">
    {ready ? 'OFFLINE READY' : error ? 'Offline installation unavailable — reconnect and reload before your rally.' : 'Installing offline files — stay online until OFFLINE READY.'}
    {needRefresh && <span> · Update available. {active ? 'Finish this run to update.' : <button className="small-button" onClick={() => void updateServiceWorker(true)}>UPDATE APP</button>}</span>}
  </div>
}
