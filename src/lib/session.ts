import type { RallyEventLog, RallyResult, RallySession, RallySettings, TcLog } from '../types'
import { idealElapsedSecondsFromAnchor, validateSectors } from './tsd.ts'

export function runIsActive(session: RallySession) {
  return session.status === 'armed' || session.status === 'running'
}

/** Manual roadbook correction aligns the live odometer; time rewind alone does not. */
export function tcOdoAdjustment(tc: TcLog, correctedKm: number, suggestedKm: number | null, source: 'manual' | 'gps-auto') {
  const adjustment = source === 'manual' ? correctedKm - (suggestedKm ?? tc.odoKm) : 0
  return { adjustment, offsetDelta: adjustment - (tc.liveOdoAdjustmentKm ?? 0) }
}

export function sessionResult(session: RallySession, rawKm: number, setup: RallySettings, nowMs: number): RallyResult {
  if (session.status === 'stopped' && session.finalResult) return session.finalResult
  const settings = session.settingsSnapshot ?? setup
  const distanceKm = Math.max(0, Math.max(0, rawKm - session.rawBaselineKm) * settings.calibrationFactor + session.manualOffsetKm)
  const endMs = session.status === 'stopped' ? (session.stopMs ?? nowMs) : nowMs
  const actualElapsedSeconds = session.startMs !== null && session.status !== 'idle' && session.status !== 'armed'
    ? Math.max(0, (endMs - session.startMs) / 1000) : 0
  const idealElapsedSeconds = idealElapsedSecondsFromAnchor(distanceKm, settings.sectors,
    session.timingAnchorDistanceKm, session.timingAnchorIdealElapsedSeconds)
  return { distanceKm, actualElapsedSeconds, idealElapsedSeconds, deltaSeconds: actualElapsedSeconds - idealElapsedSeconds }
}

export function startSession(current: RallySession, status: 'armed' | 'running', startMs: number,
  rawKm: number, settings: RallySettings, event: RallyEventLog): RallySession {
  if (current.status !== 'idle') throw new Error('End and archive the current run before starting another.')
  if (!Number.isFinite(startMs)) throw new Error('Set a valid official start time.')
  const errors = validateSectors(settings.sectors)
  if (errors.length) throw new Error(errors[0])
  if (!(settings.calibrationFactor > 0) || !Number.isFinite(settings.calibrationFactor)) throw new Error('Set a valid calibration factor.')
  return {
    id: crypto.randomUUID(), settingsSnapshot: structuredClone(settings), status, startMs, stopMs: null,
    rawBaselineKm: rawKm, manualOffsetKm: 0, timingAnchorDistanceKm: 0, timingAnchorIdealElapsedSeconds: 0,
    tcCount: 0, tcLogs: [], sftcLogs: [], pendingRestartTcId: null, pendingSftcId: null, eventLogs: [event]
  }
}

export function finishSession(session: RallySession, rawKm: number, settings: RallySettings, nowMs: number): RallySession {
  if (session.status === 'stopped' && session.finalResult) return session
  const stopped: RallySession = { ...session, status: 'stopped', stopMs: session.stopMs ?? nowMs,
    settingsSnapshot: session.settingsSnapshot ?? structuredClone(settings), pendingRestartTcId: null, pendingSftcId: null }
  return { ...stopped, finalResult: sessionResult(stopped, rawKm, settings, nowMs) }
}

export function restoreSession(session: RallySession, settings: RallySettings, rawKm: number): RallySession {
  if (session.status === 'idle') return session
  const restored = { ...session, id: session.id ?? crypto.randomUUID(), settingsSnapshot: session.settingsSnapshot ?? structuredClone(settings) }
  return restored.status === 'stopped' ? finishSession(restored, rawKm, settings, Date.now()) : restored
}
