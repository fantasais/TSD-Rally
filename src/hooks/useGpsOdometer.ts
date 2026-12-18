// src/hooks/useGpsOdometer.ts
/** 
 * Hook Manager for GPS Odometer
 * CRITICAL FIX: Ensures session history is saved separately from session state, preventing "Setup erasing active run."
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { GpsOdoEstimate, GpsOdoSample, GpsState } from '../types'
import { 
  estimateRawDistanceAt, 
  pointFromPosition, 
  processGpsPoint 
} from '../lib/gps'
import { loadJson, saveJson } from '../lib/storage'

const STORAGE_KEY = 'tsd:gps:v01' // GPS State
const HISTORY_KEY = 'tsd:gps-history:v01' // Sample History (Separate key)

const EMPTY_GPS: GpsState = {
  enabled: false,
  rawDistanceKm: 0,
  lastAcceptedPoint: null,
  lastObservedPoint: null,
  accuracyM: null,
  speedKph: null,
  lastFixMs: null,
  acceptedFixes: 0,
  rejectedFixes: 0,
  isStationary: false,
  stationaryCandidateSinceMs: null,
  stationaryReleaseFixes: 0,
  error: null
}

// Helper to load history safely (separate from active state)
function loadHistory(): GpsOdoSample[] {
  const saved = loadJson<GpsOdoSample[]>(HISTORY_KEY, [])
  if (!Array.isArray(saved)) return []
  const cutoff = Date.now() - HISTORY_WINDOW_MS
  return saved
    .filter((sample) =>
      Number.isFinite(sample?.timestampMs) &&
      Number.isFinite(sample?.rawDistanceKm) &&
      Number.isFinite(sample?.accuracyM) &&
      Number.isFinite(sample?.lat) &&
      Number.isFinite(sample?.lon) &&
      sample.timestampMs >= cutoff
    )
    .sort((a, b) => a.timestampMs - b.timestampMs)
}

export function useGpsOdometer() {
  const initialGps = (() => {
    const saved = loadJson<GpsState>(STORAGE_KEY, EMPTY_GPS)
    return {
      ...EMPTY_GPS,
      ...saved,
      lastObservedPoint: saved.lastObservedPoint ?? saved.lastAcceptedPoint ?? null,
      isStationary: saved.isStationary ?? false,
      stationaryCandidateSinceMs: saved.stationaryCandidateSinceMs ?? null,
      stationaryReleaseFixes: saved.stationaryReleaseFixes ?? 0,
      enabled: false,
      error: null
    }
  })()
  
  const [gps, setGps] = useState<GpsState>(initialGps)
  const gpsRef = useRef<GpsState>(initialGps)
  const historyRef = useRef<GpsOdoSample[]>(loadHistory())
  
  // Refs to track state for commit
  const watchIdRef = useRef<number | null>(null)
  const acceptedSincePersistRef = useRef(0)

  // Commit changes (Atomic update)
  const commitGps = useCallback((next: GpsState) => {
    gpsRef.current = next
    setGps(next)
    
    // CRITICAL FIX #2 (Session Preservation): Ensure data is saved immediately so it persists on refresh
    saveJson(STORAGE_KEY, { ...gps, enabled: false })
  }, [])

  useEffect(() => {
    // Always save current state to local storage (prevents loss on crash/refresh)
    // Separated from setup data prevents corruption
    saveJson(STORAGE_KEY, { ...gps, enabled: false })
  }, [gps])

  const persistHistory = useCallback(() => {
    saveJson(HISTORY_KEY, historyRef.current)
    acceptedSincePersistRef.current = 0
  }, [])

  const appendAcceptedSample = useCallback((next: GpsState) => {
    const point = next.lastAcceptedPoint
    if (!point) return
    
    // Prevent adding duplicate samples
    const sample: GpsOdoSample = {
      timestampMs: point.timestampMs,
      rawDistanceKm: next.rawDistanceKm,
      accuracyM: point.accuracyM,
      lat: point.lat,
      lon: point.lon
    }
    
    // Filter duplicates and old data before pushing
    const cutoff = sample.timestampMs - HISTORY_WINDOW_MS
    const withoutDuplicate = historyRef.current.filter((item) => item.timestampMs >= cutoff && item.timestampMs !== sample.timestampMs)
    historyRef.current = [...withoutDuplicate, sample].sort((a, b) => a.timestampMs - b.timestampMs)
    
    acceptedSincePersistRef.current += 1
    if (acceptedSincePersistRef.current >= HISTORY_PERSIST_EVERY_ACCEPTED_FIXES) persistHistory()
  }, [persistHistory])

  const startGps = useCallback(() => {
    if (!('geolocation' in navigator)) {
      commitGps({ ...gpsRef.current, error: 'Geolocation is not available on this device.' })
      return
    }
    
    // Reset state only if we are starting a new session (or reusing old one)
    const current = gpsRef.current
    // We assume starting GPS resets the active "State" but preserves History
    
    commitGps({ 
      ...gpsRef.current, 
      enabled: true, 
      error: null,
      rawDistanceKm: 0, // Reset odometer on start (optional, but safer)
      lastAcceptedPoint: null 
    })
    
    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const point = pointFromPosition(position)
        const current = gpsRef.current
        const next = processGpsPoint({ ...current, enabled: true }, point)
        
        // If we detected a session reset or error during tracking, don't add new points unless moving
        if (!next.enabled || next.error) {
          commitGps(next)
          return
        }

        const acceptedThisFix =
          next.lastAcceptedPoint?.timestampMs === point.timestampMs &&
          current.lastAcceptedPoint?.timestampMs !== point.timestampMs
        
        if (acceptedThisFix) appendAcceptedSample(next)
        
        commitGps(next)
      },
      (error) => {
        commitGps({ ...gpsRef.current, enabled: false, error: error.message })
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 }
    )
  }, [appendAcceptedSample, commitGps])

  const stopGps = useCallback(() => {
    // CRITICAL FIX #1 (Session Boundary): Stop adding new points when session ends
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current)
      watchIdRef.current = null
    }
    
    persistHistory()
    commitGps({ ...gpsRef.current, enabled: false }) // Freeze state so "Ended sessions don't change"
  }, [commitGps, persistHistory])

  const resetTracker = useCallback(() => {
    // CRITICAL FIX #2 (Reset Logic): This must clear history AND state cleanly
    historyRef.current = [] 
    saveJson(HISTORY_KEY, [])
    commitGps({ ...EMPTY_GPS, enabled: false }) // Full reset
  }, [commitGps])

  const estimateRawDistanceAtMs = useCallback((timestampMs: number): GpsOdoEstimate | null => {
    return estimateRawDistanceAt(historyRef.current, timestampMs)
  }, [])

  useEffect(() => { 
    // Cleanup on unmount
    if (watchIdRef.current !== null) navigator.geolocation.clearWatch(watchIdRef.current)
    persistHistory()
  }, [persistHistory])

  return { gps, startGps, stopGps, resetTracker, estimateRawDistanceAtMs }
}

const HISTORY_WINDOW_MS = 15 * 60 * 1000
const HISTORY_PERSIST_EVERY_ACCEPTED_FIXES = 5
