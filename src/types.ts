export type SegmentKind = 'speed' | 'zone'
export type ZoneType = 'DZ' | 'FZ'
export type ZoneBasis = 'speed' | 'time'
export type SegmentSourceBasis = 'speed' | 'time'

export type SpeedSector = {
  id: string
  fromKm: number
  toKm: number
  speedKph: number
  kind?: SegmentKind
  zoneType?: ZoneType
  zoneBasis?: ZoneBasis
  zoneDurationSeconds?: number
  // Original chart representation. TIME sectors retain their prescribed segment time
  // while speedKph stores the equivalent average used by the live rally display.
  sourceBasis?: SegmentSourceBasis
  sourceDurationSeconds?: number
}

export type RallySettings = {
  startDateTime: string
  calibrationFactor: number
  scratchSeconds: number
  sectors: SpeedSector[]
}

export type RallyStatus = 'idle' | 'armed' | 'running' | 'stopped'

export type TcCorrectionMethod = 'exact' | 'interpolated' | 'nearest'
export type TcOdoCorrectionSource = 'gps-auto' | 'manual'

export type RallyEventType =
  | 'session-armed'
  | 'session-started'
  | 'session-ended'
  | 'odo-adjusted'
  | 'odo-set'
  | 'tc-captured'
  | 'tc-corrected'
  | 'tc-restart'
  | 'sftc-captured'
  | 'gps-stationary-on'
  | 'gps-stationary-off'

export type RallyEventLog = {
  id: string
  atMs: number
  type: RallyEventType
  message: string
  odoKm?: number | null
}

export type TcLog = {
  id: string
  number: number
  hitMs: number
  odoKm: number
  deviationSeconds: number
  actualElapsedSeconds: number
  idealElapsedSeconds: number
  scratchSeconds: number
  gpsAccuracyM: number | null
  lat: number | null
  lon: number | null
  officialRestartMs?: number | null
  scratchOverridden?: boolean
  previousAnchorDistanceKm?: number
  previousAnchorIdealElapsedSeconds?: number
  // Original button-press capture is kept permanently in hitMs / odoKm / deviationSeconds.
  // Official marshal-time correction is stored separately so no recorded data is overwritten.
  capturedRawDistanceKm?: number
  calibrationFactorAtHit?: number
  officialHitMs?: number | null
  officialOdoKm?: number | null
  officialRawDistanceKm?: number | null
  officialActualElapsedSeconds?: number | null
  officialIdealElapsedSeconds?: number | null
  officialDeviationSeconds?: number | null
  correctionMethod?: TcCorrectionMethod | null
  correctionGpsAccuracyM?: number | null
  correctionLat?: number | null
  correctionLon?: number | null
  odoCorrectionSource?: TcOdoCorrectionSource | null
  liveOdoAdjustmentKm?: number
}

export type SftcLog = {
  id: string
  number: number
  hitMs: number
  cardTimeMs: number
  odoKm: number
  deviationSeconds: number
  actualElapsedSeconds: number
  idealElapsedSeconds: number
  gpsAccuracyM: number | null
  lat: number | null
  lon: number | null
}

export type RallySession = {
  id?: string
  settingsSnapshot?: RallySettings
  finalResult?: RallyResult
  finalResultSource?: 'captured' | 'end-event' | 'legacy-estimate' | 'legacy-unverified'
  resultSettingsInferred?: boolean
  status: RallyStatus
  startMs: number | null
  stopMs: number | null
  rawBaselineKm: number
  manualOffsetKm: number
  timingAnchorDistanceKm: number
  timingAnchorIdealElapsedSeconds: number
  tcCount: number
  tcLogs?: TcLog[]
  sftcLogs?: SftcLog[]
  pendingRestartTcId?: string | null
  pendingSftcId?: string | null
  eventLogs?: RallyEventLog[]
}

export type RallyResult = {
  distanceKm: number
  actualElapsedSeconds: number
  idealElapsedSeconds: number
  deltaSeconds: number
}

export type GpsPoint = {
  lat: number
  lon: number
  accuracyM: number
  speedMps: number | null
  timestampMs: number
}

export type GpsOdoSample = {
  trackingSegment?: number
  timestampMs: number
  rawDistanceKm: number
  accuracyM: number
  lat: number
  lon: number
}

export type GpsOdoEstimate = GpsOdoSample & {
  method: TcCorrectionMethod
  sourceBeforeMs: number
  sourceAfterMs: number
}

export type GpsState = {
  lastReceivedFixMs?: number | null
  trackingSegment?: number
  distanceUncertain?: boolean
  enabled: boolean
  rawDistanceKm: number
  lastAcceptedPoint: GpsPoint | null
  lastObservedPoint: GpsPoint | null
  accuracyM: number | null
  speedKph: number | null
  lastFixMs: number | null
  acceptedFixes: number
  rejectedFixes: number
  isStationary: boolean
  stationaryCandidateSinceMs: number | null
  stationaryReleaseFixes: number
  stationaryReleasePoint?: GpsPoint | null
  error: string | null
}
