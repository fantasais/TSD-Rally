import type { GpsOdoEstimate, GpsOdoSample, GpsPoint, GpsState } from '../types'
import { isGpsPoint } from './validation.ts'

export const MAX_FIX_GAP_MS = 10_000
export const STALE_FIX_MS = 5_000
export const STATIONARY_RELEASE_FIXES = 3
const MAX_REASONABLE_SPEED_KPH = 180

export function haversineMeters(a: GpsPoint, b: GpsPoint): number {
  const rad = Math.PI / 180
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function pointFromPosition(position: GeolocationPosition): GpsPoint {
  return { lat: position.coords.latitude, lon: position.coords.longitude, accuracyM: position.coords.accuracy,
    speedMps: Number.isFinite(position.coords.speed) ? position.coords.speed : null, timestampMs: position.timestamp }
}

export function processGpsPoint(state: GpsState, point: GpsPoint): GpsState {
  const received = { ...state, lastReceivedFixMs: Math.max(state.lastReceivedFixMs ?? 0, point.timestampMs) }
  const reject = () => ({ ...received, rejectedFixes: state.rejectedFixes + 1,
    ...(state.isStationary ? { stationaryReleaseFixes: 0, stationaryReleasePoint: null } : {}) })
  if (!isGpsPoint(point) || point.accuracyM > 50 || (point.speedMps !== null && (point.speedMps < 0 || point.speedMps * 3.6 > MAX_REASONABLE_SPEED_KPH))) return reject()
  const observed = state.lastObservedPoint ?? state.lastAcceptedPoint
  if (observed && point.timestampMs <= observed.timestampMs) return reject()
  const trusted = { ...received, accuracyM: point.accuracyM, lastFixMs: point.timestampMs, error: null,
    acceptedFixes: state.acceptedFixes + 1, lastObservedPoint: point }
  const rebase = (gap: boolean): GpsState => ({ ...trusted, lastAcceptedPoint: point,
    speedKph: point.speedMps === null ? null : point.speedMps * 3.6,
    isStationary: gap && state.isStationary, stationaryCandidateSinceMs: point.speedMps !== null && point.speedMps < 0.4 ? point.timestampMs : null,
    stationaryReleaseFixes: 0, stationaryReleasePoint: null, distanceUncertain: state.distanceUncertain || gap,
    trackingSegment: (state.trackingSegment ?? 0) + (gap ? 1 : 0) })

  if (!state.lastAcceptedPoint) return rebase(false)
  // A recovery fix establishes a fresh coordinate baseline. The missing path is
  // deliberately not reconstructed as a straight line; subsequent fixes resume normally.
  if (observed && point.timestampMs - observed.timestampMs > MAX_FIX_GAP_MS) return rebase(true)

  const anchor = state.lastAcceptedPoint
  const dt = (point.timestampMs - anchor.timestampMs) / 1000
  if (dt <= 0) return reject()
  const segmentM = haversineMeters(anchor, point)
  const impliedSpeedKph = segmentM / dt * 3.6
  const observedDt = observed ? (point.timestampMs - observed.timestampMs) / 1000 : dt
  const observedM = observed ? haversineMeters(observed, point) : segmentM
  if (impliedSpeedKph > MAX_REASONABLE_SPEED_KPH || observedM / observedDt * 3.6 > MAX_REASONABLE_SPEED_KPH) return reject()
  const accuracy = Math.min(anchor.accuracyM, point.accuracyM)
  const reportedStopped = point.speedMps !== null && point.speedMps < 0.4
  const inferredStopped = point.speedMps === null && observedM < Math.max(3, Math.min(observed?.accuracyM ?? accuracy, point.accuracyM) * 0.75)
  const looksStopped = reportedStopped || inferredStopped

  if (state.isStationary) {
    const bySpeed = point.speedMps !== null && point.speedMps >= 0.8
    const byDistance = !reportedStopped && segmentM >= Math.max(10, accuracy * 2)
    const observationAccuracy = Math.max(observed?.accuracyM ?? accuracy, point.accuracyM)
    const previousCandidate = state.stationaryReleasePoint
    const progressed = !previousCandidate || segmentM > haversineMeters(anchor, previousCandidate) + Math.max(0.5, accuracy * 0.05)
    const displaced = segmentM >= Math.max(3, accuracy * 1.25) && observedM >= Math.max(0.75, observationAccuracy * 0.1)
    const speedConsistent = point.speedMps === null || observedM <= point.speedMps * observedDt + Math.max(5, observationAccuracy * 2)
    const credible = (bySpeed || byDistance) && displaced && progressed && speedConsistent && observedDt <= STALE_FIX_MS / 1000
    const releaseFixes = credible ? (state.stationaryReleaseFixes ?? 0) + 1 : 0
    if (releaseFixes < STATIONARY_RELEASE_FIXES) return { ...trusted, speedKph: 0,
      stationaryReleaseFixes: releaseFixes, stationaryReleasePoint: credible ? point : null }
    return { ...trusted, rawDistanceKm: state.rawDistanceKm + segmentM / 1000,
      lastAcceptedPoint: point, speedKph: point.speedMps === null ? observedM / observedDt * 3.6 : point.speedMps * 3.6,
      isStationary: false, stationaryCandidateSinceMs: null, stationaryReleaseFixes: 0, stationaryReleasePoint: null }
  }

  const candidate = looksStopped ? (state.stationaryCandidateSinceMs ?? point.timestampMs) : null
  if (candidate !== null && point.timestampMs - candidate >= 3000) {
    return { ...trusted, isStationary: true, speedKph: 0, stationaryCandidateSinceMs: candidate, stationaryReleaseFixes: 0, stationaryReleasePoint: null }
  }
  const noiseGate = point.speedMps === null ? Math.max(3, accuracy * 1.25) : Math.max(1.5, accuracy * 0.15)
  if (segmentM < noiseGate || (reportedStopped && segmentM < Math.max(15, accuracy * 2))) {
    return { ...trusted, speedKph: reportedStopped ? 0 : (point.speedMps === null ? null : point.speedMps * 3.6), stationaryCandidateSinceMs: candidate }
  }
  return { ...trusted, rawDistanceKm: state.rawDistanceKm + segmentM / 1000, lastAcceptedPoint: point,
    speedKph: point.speedMps === null ? impliedSpeedKph : point.speedMps * 3.6,
    isStationary: false, stationaryCandidateSinceMs: candidate, stationaryReleaseFixes: 0 }
}

export function gpsQuality(gps: GpsState, nowMs: number): 'OFF' | 'ACQUIRING' | 'STALE' | 'DEGRADED' | 'LIVE' {
  if (!gps.enabled) return 'OFF'
  if (gps.lastFixMs === null) return 'ACQUIRING'
  if (nowMs - gps.lastFixMs > STALE_FIX_MS || gps.lastFixMs > nowMs + 5000) return 'STALE'
  if (gps.error) return 'DEGRADED'
  if ((gps.lastReceivedFixMs ?? gps.lastFixMs) > gps.lastFixMs) return 'DEGRADED'
  return 'LIVE'
}

export function estimateRawDistanceAt(samples: GpsOdoSample[], targetMs: number,
  maxInterpolationGapMs = 6000, maxNearestAgeMs = 2500): GpsOdoEstimate | null {
  if (!Number.isFinite(targetMs) || !samples.length) return null
  const ordered = [...samples].sort((a, b) => a.timestampMs - b.timestampMs)
  let before: GpsOdoSample | null = null, after: GpsOdoSample | null = null
  for (const sample of ordered) {
    if (sample.timestampMs === targetMs) return { ...sample, method: 'exact', sourceBeforeMs: targetMs, sourceAfterMs: targetMs }
    if (sample.timestampMs < targetMs) before = sample
    else { after = sample; break }
  }
  if (before && after) {
    // No estimate through an explicit tracking discontinuity, even if fixes are close.
    if ((before.trackingSegment ?? 0) !== (after.trackingSegment ?? 0)) return null
    const gap = after.timestampMs - before.timestampMs
    if (gap > 0 && gap <= maxInterpolationGapMs) {
      const ratio = (targetMs - before.timestampMs) / gap
      return { timestampMs: targetMs, rawDistanceKm: before.rawDistanceKm + (after.rawDistanceKm - before.rawDistanceKm) * ratio,
        accuracyM: Math.max(before.accuracyM, after.accuracyM), lat: before.lat + (after.lat - before.lat) * ratio,
        lon: before.lon + (after.lon - before.lon) * ratio, method: 'interpolated', sourceBeforeMs: before.timestampMs, sourceAfterMs: after.timestampMs }
    }
  }
  const candidates = [before, after].filter((s): s is GpsOdoSample => s !== null)
  if (!candidates.length) return null
  const nearest = candidates.reduce((best, s) => Math.abs(s.timestampMs - targetMs) < Math.abs(best.timestampMs - targetMs) ? s : best)
  if (Math.abs(nearest.timestampMs - targetMs) > maxNearestAgeMs) return null
  return { ...nearest, timestampMs: targetMs, method: 'nearest', sourceBeforeMs: nearest.timestampMs, sourceAfterMs: nearest.timestampMs }
}
