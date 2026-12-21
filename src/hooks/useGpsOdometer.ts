import { useCallback, useEffect, useRef, useState } from 'react'
import type { GpsOdoSample, GpsState } from '../types'
import { estimateRawDistanceAt, pointFromPosition, processGpsPoint } from '../lib/gps'
import { GPS_KEY, HISTORY_KEY, loadJson, saveJson } from '../lib/storage'

const HISTORY_WINDOW_MS = 15 * 60 * 1000
export const EMPTY_GPS: GpsState = {
  enabled: false, rawDistanceKm: 0, lastAcceptedPoint: null, lastObservedPoint: null,
  accuracyM: null, speedKph: null, lastFixMs: null, lastReceivedFixMs: null,
  acceptedFixes: 0, rejectedFixes: 0, isStationary: false, stationaryCandidateSinceMs: null,
  stationaryReleaseFixes: 0, trackingSegment: 0, distanceUncertain: false, error: null
}

export function useGpsOdometer() {
  const [initial] = useState(() => {
    const saved = loadJson<GpsState>(GPS_KEY, EMPTY_GPS)
    return { gps: { ...EMPTY_GPS, ...saved, enabled: false, error: null, speedKph: null, lastFixMs: null,
      lastReceivedFixMs: null, lastAcceptedPoint: null, lastObservedPoint: null, isStationary: false,
      stationaryCandidateSinceMs: null, stationaryReleaseFixes: 0, stationaryReleasePoint: null,
      distanceUncertain: saved.distanceUncertain || saved.enabled,
      trackingSegment: (saved.trackingSegment ?? 0) + 1 },
      history: loadJson<GpsOdoSample[]>(HISTORY_KEY, []).filter(s => s.timestampMs >= Date.now() - HISTORY_WINDOW_MS) }
  })
  const [gps, setGps] = useState<GpsState>(initial.gps)
  const gpsRef = useRef(gps)
  const historyRef = useRef(initial.history)
  const watchRef = useRef<number | null>(null)
  const generationRef = useRef(0)
  const sampleCountRef = useRef(0)

  const persist = useCallback(() => {
    saveJson(GPS_KEY, gpsRef.current)
    saveJson(HISTORY_KEY, historyRef.current)
  }, [])
  const commit = useCallback((next: GpsState) => {
    gpsRef.current = next
    setGps(next)
    saveJson(GPS_KEY, next)
  }, [])
  const stopGps = useCallback(() => {
    generationRef.current++
    if (watchRef.current !== null) navigator.geolocation.clearWatch(watchRef.current)
    watchRef.current = null
    commit({ ...gpsRef.current, enabled: false, speedKph: null })
    persist()
  }, [commit, persist])

  const startGps = useCallback(() => {
    if (watchRef.current !== null) return
    if (!navigator.geolocation) { commit({ ...gpsRef.current, error: 'Geolocation is unavailable.' }); return }
    const generation = ++generationRef.current
    const previous = gpsRef.current
    commit({ ...previous, enabled: true, error: null, speedKph: null, lastFixMs: null, lastReceivedFixMs: null,
      lastAcceptedPoint: null, lastObservedPoint: null, isStationary: false,
      stationaryCandidateSinceMs: null, stationaryReleaseFixes: 0, stationaryReleasePoint: null,
      distanceUncertain: previous.distanceUncertain || previous.lastFixMs !== null,
      trackingSegment: (previous.trackingSegment ?? 0) + 1 })
    const id = navigator.geolocation.watchPosition(position => {
      if (generation !== generationRef.current) return
      const point = pointFromPosition(position)
      const next = processGpsPoint(gpsRef.current, point)
      if (next.lastFixMs === point.timestampMs && next.acceptedFixes > gpsRef.current.acceptedFixes) {
        historyRef.current = [...historyRef.current.filter(s => s.timestampMs >= point.timestampMs - HISTORY_WINDOW_MS && s.timestampMs !== point.timestampMs),
          { timestampMs: point.timestampMs, rawDistanceKm: next.rawDistanceKm, accuracyM: point.accuracyM,
            lat: point.lat, lon: point.lon, trackingSegment: next.trackingSegment }]
        if (++sampleCountRef.current % 5 === 0) saveJson(HISTORY_KEY, historyRef.current)
      }
      commit(next)
    }, error => {
      if (generation !== generationRef.current) return
      if (error.code === 1) {
        generationRef.current++
        if (watchRef.current !== null) navigator.geolocation.clearWatch(watchRef.current)
        watchRef.current = null
      }
      commit({ ...gpsRef.current, enabled: error.code !== 1, speedKph: null, error: error.message })
    }, { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 })
    // A permission callback can run before watchPosition returns in test/browser implementations.
    if (generation === generationRef.current) watchRef.current = id
    else navigator.geolocation.clearWatch(id)
  }, [commit])

  const retryGps = useCallback(() => { stopGps(); startGps() }, [stopGps, startGps])
  const clearDistanceWarning = useCallback(() => commit({ ...gpsRef.current, distanceUncertain: false }), [commit])
  const resetTracker = useCallback(() => {
    stopGps(); historyRef.current = []; commit({ ...EMPTY_GPS }); persist()
  }, [stopGps, commit, persist])
  const estimateRawDistanceAtMs = useCallback((ms: number) => estimateRawDistanceAt(historyRef.current, ms), [])

  useEffect(() => {
    const flush = () => persist()
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', flush)
    return () => {
      generationRef.current++
      if (watchRef.current !== null) navigator.geolocation.clearWatch(watchRef.current)
      watchRef.current = null
      // Persist the latest refs without dispatching state during unmount.
      persist()
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', flush)
    }
  }, [persist])
  return { gps, startGps, stopGps, retryGps, resetTracker, clearDistanceWarning, estimateRawDistanceAtMs }
}
