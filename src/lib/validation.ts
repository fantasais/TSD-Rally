import type { GpsState, RallySession, RallySettings } from '../types'

const record = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value)
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const nullableNumber = (value: unknown) => value === null || finite(value)

export function isSettings(value: unknown): value is RallySettings {
  if (!record(value) || typeof value.startDateTime !== 'string' || !finite(value.calibrationFactor) || value.calibrationFactor <= 0 ||
    !finite(value.scratchSeconds) || value.scratchSeconds < 0 || !Array.isArray(value.sectors)) return false
  return value.sectors.every((s: unknown) => record(s) && typeof s.id === 'string' &&
    ['fromKm', 'toKm', 'speedKph'].every(key => finite(s[key])) &&
    (s.kind === undefined || ['speed', 'zone'].includes(s.kind)) &&
    (s.zoneType === undefined || ['DZ', 'FZ'].includes(s.zoneType)) &&
    (s.zoneBasis === undefined || ['speed', 'time'].includes(s.zoneBasis)) &&
    (s.sourceBasis === undefined || ['speed', 'time'].includes(s.sourceBasis)) &&
    ['zoneDurationSeconds', 'sourceDurationSeconds'].every(key => s[key] === undefined || finite(s[key])))
}

export function isSession(value: unknown): value is RallySession {
  if (!record(value) || !['idle', 'armed', 'running', 'stopped'].includes(value.status) ||
    !['startMs', 'stopMs'].every(key => nullableNumber(value[key])) ||
    !['rawBaselineKm', 'manualOffsetKm', 'timingAnchorDistanceKm', 'timingAnchorIdealElapsedSeconds', 'tcCount'].every(key => finite(value[key]))) return false
  if (value.status !== 'idle' && !finite(value.startMs)) return false
  if (value.id !== undefined && typeof value.id !== 'string') return false
  if (value.finalResultSource !== undefined && !['captured', 'end-event', 'legacy-estimate', 'legacy-unverified'].includes(value.finalResultSource)) return false
  if (value.resultSettingsInferred !== undefined && typeof value.resultSettingsInferred !== 'boolean') return false
  if (value.settingsSnapshot !== undefined && !isSettings(value.settingsSnapshot)) return false
  if (value.finalResult !== undefined && (!record(value.finalResult) ||
    !['distanceKm', 'actualElapsedSeconds', 'idealElapsedSeconds', 'deltaSeconds'].every(key => finite(value.finalResult[key])))) return false
  for (const key of ['tcLogs', 'sftcLogs']) {
    if (value[key] !== undefined && (!Array.isArray(value[key]) || !value[key].every((log: unknown) => record(log) &&
      typeof log.id === 'string' && ['number', 'hitMs', 'odoKm', 'deviationSeconds', 'actualElapsedSeconds', 'idealElapsedSeconds'].every(field => finite(log[field])) &&
      nullableNumber(log.gpsAccuracyM) && nullableNumber(log.lat) && nullableNumber(log.lon) &&
      (key !== 'tcLogs' || finite(log.scratchSeconds)) && (key !== 'sftcLogs' || finite(log.cardTimeMs)) &&
      ['officialHitMs', 'officialOdoKm', 'officialRawDistanceKm', 'officialActualElapsedSeconds', 'officialIdealElapsedSeconds',
        'officialDeviationSeconds', 'officialRestartMs', 'previousAnchorDistanceKm', 'previousAnchorIdealElapsedSeconds', 'capturedRawDistanceKm', 'calibrationFactorAtHit', 'liveOdoAdjustmentKm']
        .every(field => log[field] === undefined || nullableNumber(log[field]))))) return false
  }
  if (value.eventLogs !== undefined && (!Array.isArray(value.eventLogs) || !value.eventLogs.every((event: unknown) =>
    record(event) && typeof event.id === 'string' && finite(event.atMs) && typeof event.type === 'string' && typeof event.message === 'string' &&
    (event.odoKm === undefined || nullableNumber(event.odoKm))))) return false
  return ['pendingRestartTcId', 'pendingSftcId'].every(key => value[key] === undefined || value[key] === null || typeof value[key] === 'string')
}

export function isGpsPoint(value: unknown): boolean {
  return record(value) && ['lat', 'lon', 'accuracyM', 'timestampMs'].every(key => finite(value[key])) &&
    Math.abs(value.lat) <= 90 && Math.abs(value.lon) <= 180 && value.accuracyM >= 0 && nullableNumber(value.speedMps)
}

export function isGps(value: unknown): value is GpsState {
  return record(value) && finite(value.rawDistanceKm) && value.rawDistanceKm >= 0 && typeof value.enabled === 'boolean' &&
    ['acceptedFixes', 'rejectedFixes'].every(key => finite(value[key])) &&
    ['lastFixMs', 'accuracyM', 'speedKph'].every(key => nullableNumber(value[key])) &&
    (value.lastAcceptedPoint === null || isGpsPoint(value.lastAcceptedPoint)) &&
    (value.lastObservedPoint === undefined || value.lastObservedPoint === null || isGpsPoint(value.lastObservedPoint)) &&
    (value.lastReceivedFixMs === undefined || nullableNumber(value.lastReceivedFixMs)) &&
    (value.trackingSegment === undefined || (finite(value.trackingSegment) && value.trackingSegment >= 0)) &&
    (value.distanceUncertain === undefined || typeof value.distanceUncertain === 'boolean') &&
    (value.isStationary === undefined || typeof value.isStationary === 'boolean') &&
    (value.stationaryCandidateSinceMs === undefined || nullableNumber(value.stationaryCandidateSinceMs)) &&
    (value.stationaryReleaseFixes === undefined || finite(value.stationaryReleaseFixes)) &&
    (value.stationaryReleasePoint === undefined || value.stationaryReleasePoint === null || isGpsPoint(value.stationaryReleasePoint))
}

export function validateStoredValue(key: string, value: unknown): boolean {
  if (key === 'tsd:settings:v03') return isSettings(value)
  if (key === 'tsd:session:v03') return isSession(value)
  if (key === 'tsd:gps:v01') return isGps(value)
  if (key === 'tsd:archives:v01') return Array.isArray(value) && value.every(isSession)
  if (key === 'tsd:gps-history:v01') return Array.isArray(value) && value.every(s => record(s) &&
    ['timestampMs', 'rawDistanceKm', 'accuracyM', 'lat', 'lon'].every(field => finite(s[field])) &&
    s.rawDistanceKm >= 0 && s.accuracyM >= 0 && Math.abs(s.lat) <= 90 && Math.abs(s.lon) <= 180 &&
    (s.trackingSegment === undefined || (finite(s.trackingSegment) && s.trackingSegment >= 0)))
  return true
}
