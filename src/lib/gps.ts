// src/lib/gps.ts
/** 
 * GPS Logic - Core Odometer and Movement Detection
 * CRITICAL FIX: Heartbeat logic to prevent bridging distance across long outages.
 */

import type { GpsPoint, GpsState, GpsOdoSample } from '../types'

const EARTH_RADIUS_M = 6_371_000
const MAX_ACCURACY_M = 50
const MAX_REASONABLE_SPEED_KPH = 180
const STATIONARY_SPEED_MPS = 0.4   // Slow movement threshold
const STATIONARY_RELEASE_SPEED_MPS = 0.8
const STATIONARY_CONFIRM_MS = 3_000
const HEARTBEAT_THRESHOLD_MS = 5_000 // Do not trust fixes if >5 seconds old and stationary
const MIN_MOVEMENT_INTERVAL_MS = 10_000 

export function haversineMeters(a: GpsPoint, b: GpsPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLon = toRad(b.lon - a.lon)
  const lat1 = toRad(a.lat)
  const lat2 = toRad(b.lat)

  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function pointFromPosition(position: GeolocationPosition): GpsPoint {
  return {
    lat: position.coords.latitude,
    lon: position.coords.longitude,
    accuracyM: position.coords.accuracy,
    speedMps: Number.isFinite(position.coords.speed) ? position.coords.speed : null,
    timestampMs: position.timestamp
  }
}

export function processGpsPoint(state: GpsState, point: GpsPoint): GpsState {
  const base: GpsState = {
    ...state,
    lastObservedPoint: state.lastObservedPoint ?? state.lastAcceptedPoint ?? null,
    isStationary: state.isStationary ?? false,
    stationaryCandidateSinceMs: state.stationaryCandidateSinceMs ?? null,
    stationaryReleaseFixes: state.stationaryReleaseFixes ?? 0,
    accuracyM: point.accuracyM,
    speedKph: point.speedMps === null ? state.speedKph : point.speedMps * 3.6,
    lastFixMs: point.timestampMs,
    error: null
  }

  // Check 1: Accuracy Threshold
  if (point.accuracyM > MAX_ACCURACY_M) {
    return { ...base, rejectedFixes: state.rejectedFixes + 1 }
  }

  // Check 2: Stale Fix / Heartbeat Failure (prevents bridging distance)
  const lastAccepted = state.lastAcceptedPoint ?? state.lastObservedPoint
  const dtSinceLastFix = point.timestampMs - lastAccepted?.timestampMs || Date.now() - 3600000

  if (!state.isStationary && point.timestampMs - lastAccepted?.timestampMs > HEARTBEAT_THRESHOLD_MS) {
    // If device is stationary and fix is >5 seconds old, do not add distance yet
    return base
  }

  if (!state.lastAcceptedPoint) {
    const lowSpeed = point.speedMps !== null && point.speedMps < STATIONARY_SPEED_MPS
    return {
      ...base,
      lastAcceptedPoint: point,
      lastObservedPoint: point,
      stationaryCandidateSinceMs: lowSpeed ? point.timestampMs : null,
      acceptedFixes: state.acceptedFixes + 1
    }
  }

  const previous = state.lastAcceptedPoint
  const dtSeconds = (point.timestampMs - previous.timestampMs) / 1000
  if (dtSeconds <= 0) return { ...base, rejectedFixes: state.rejectedFixes + 1 }

  const segmentM = haversineMeters(previous, point)
  
  // Check for Implausible Speeds
  const impliedSpeedKph = (segmentM / dtSeconds) * 3.6
  if (impliedSpeedKph > MAX_REASONABLE_SPEED_KPH) {
    return { ...base, rejectedFixes: state.rejectedFixes + 1 }
  }

  // Check for Stationary Detection Logic
  const observedPrevious = state.lastObservedPoint ?? previous
  const observedDtSeconds = Math.max(0, (point.timestampMs - observedPrevious.timestampMs) / 1000)
  const observedSegmentM = observedDtSeconds > 0 ? haversineMeters(observedPrevious, point) : 0
  
  const observationNoiseGateM = Math.max(1.5, Math.min(observedPrevious.accuracyM, point.accuracyM) * 0.15)

  const reportedStopped = point.speedMps !== null &&
    point.speedMps < STATIONARY_SPEED_MPS &&
    (observedDtSeconds <= 0 || observedSegmentM < Math.max(2.5, observationNoiseGateM * 1.5))
    
  const inferredStopped = point.speedMps === null && observedDtSeconds > 0 && observedDtSeconds <= 5 && observedSegmentM < Math.max(2.5, observationNoiseGateM)
  
  const looksStationary = reportedStopped || inferredStopped

  // Check: If stationary, only add distance after confirmed movement resume
  if (state.isStationary) {
    const releaseBySpeed = point.speedMps !== null && point.speedMps >= STATIONARY_RELEASE_SPEED_MPS
    const releaseByMovement = observedDtSeconds > 0 &&
      observedDtSeconds <= 5 &&
      observedSegmentM >= Math.max(4, observationNoiseGateM * 2)
  
    const releaseFixes = releaseByMovement ? (state.stationaryReleaseFixes ?? 0) + 1 : 0

    if (!releaseBySpeed && releaseFixes < STATIONARY_RELEASE_FIXES) {
      return {
        ...base,
        lastObservedPoint: point,
        isStationary: true,
        stationaryCandidateSinceMs: state.stationaryCandidateSinceMs ?? point.timestampMs,
        stationaryReleaseFixes: releaseFixes,
        rejectedFixes: state.rejectedFixes + 1
      }
    }

    const noiseGateM = Math.max(1.5, Math.min(previous.accuracyM, point.accuracyM) * 0.15)
    const addSegment = segmentM >= noiseGateM
    
    return {
      ...base,
      rawDistanceKm: state.rawDistanceKm + (addSegment ? segmentM / 1000 : 0),
      lastAcceptedPoint: point,
      lastObservedPoint: point,
      speedKph: point.speedMps === null ? impliedSpeedKph : point.speedMps * 3.6,
      acceptedFixes: state.acceptedFixes + 1,
      isStationary: false,
      stationaryCandidateSinceMs: null,
      stationaryReleaseFixes: 0
    }
  }

  // Moving mode - check freshness of stationary confirmation
  const candidateSinceMs = looksStationary
    ? (state.stationaryCandidateSinceMs ?? point.timestampMs)
    : null
  
  const stationaryConfirmed = candidateSinceMs !== null && point.timestampMs - candidateSinceMs >= STATIONARY_CONFIRM_MS

  if (stationaryConfirmed) {
    return {
      ...base,
      lastObservedPoint: point,
      isStationary: true,
      stationaryCandidateSinceMs: candidateSinceMs,
      stationaryReleaseFixes: 0,
      rejectedFixes: state.rejectedFixes + 1
    }
  }

  const noiseGateM = Math.max(1.5, Math.min(previous.accuracyM, point.accuracyM) * 0.15)
  const deviceSaysStopped = point.speedMps !== null && point.speedMps < 0.5
  
  if (segmentM < noiseGateM || (deviceSaysStopped && segmentM < 5)) {
    return {
      ...base,
      lastObservedPoint: point,
      stationaryCandidateSinceMs: candidateSinceMs,
      rejectedFixes: state.rejectedFixes + 1
    }
  }

  return {
    ...base,
    rawDistanceKm: state.rawDistanceKm + segmentM / 1000,
    lastAcceptedPoint: point,
    lastObservedPoint: point,
    speedKph: point.speedMps === null ? impliedSpeedKph : point.speedMps * 3.6,
    acceptedFixes: state.acceptedFixes + 1,
    isStationary: false,
    stationaryCandidateSinceMs: candidateSinceMs,
    stationaryReleaseFixes: 0
  }
}

export function estimateRawDistanceAt(
  samples: GpsOdoSample[],
  targetMs: number,
  maxInterpolationGapMs = 6_000,
  maxNearestAgeMs = 2_500
): GpsOdoEstimate | null {
  if (!Number.isFinite(targetMs) || samples.length === 0) return null

  const ordered = [...samples].sort((a, b) => a.timestampMs - b.timestampMs)

  let before: GpsOdoSample | null = null
  let after: GpsOdoSample | null = null

  for (const sample of ordered) {
    if (sample.timestampMs === targetMs) {
      return {
        ...sample,
        method: 'exact',
        sourceBeforeMs: sample.timestampMs,
        sourceAfterMs: sample.timestampMs
      }
    }
    if (sample.timestampMs < targetMs) before = sample
    if (sample.timestampMs > targetMs) {
      after = sample
      break
    }
  }

  // Check interpolation validity
  if (before && after) {
    const gapMs = after.timestampMs - before.timestampMs
    if (gapMs > 0 && gapMs <= maxInterpolationGapMs) {
      const ratio = (targetMs - before.timestampMs) / gapMs
      return {
        timestampMs: targetMs,
        rawDistanceKm: before.rawDistanceKm + (after.rawDistanceKm - before.rawDistanceKm) * ratio,
        accuracyM: Math.max(before.accuracyM, after.accuracyM),
        lat: before.lat + (after.lat - before.lat) * ratio,
        lon: before.lon + (after.lon - before.lon) * ratio,
        method: 'interpolated',
        sourceBeforeMs: before.timestampMs,
        sourceAfterMs: after.timestampMs
      }
    }
  }

  // If gap too large, use nearest valid point only
  const candidates = [before, after].filter((sample): sample is GpsOdoSample => sample !== null)
  if (!candidates.length) return null
  const nearest = candidates.reduce((best, sample) =>
    Math.abs(sample.timestampMs - targetMs) < Math.abs(best.timestampMs - targetMs) ? sample : best
  )
  if (Math.abs(nearest.timestampMs - targetMs) > maxNearestAgeMs) return null

  return {
    ...nearest,
    timestampMs: targetMs,
    method: 'nearest',
    sourceBeforeMs: nearest.timestampMs,
    sourceAfterMs: nearest.timestampMs
  }
}
