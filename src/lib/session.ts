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
  return resultAtDistance(session, distanceKm, settings, nowMs)
}

function resultAtDistance(session: RallySession, distanceKm: number, settings: RallySettings, nowMs: number): RallyResult {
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
  return { ...stopped, finalResult: sessionResult(stopped, rawKm, settings, nowMs), finalResultSource: 'captured' }
}

export function restoreSession(session: RallySession, settings: RallySettings, rawKm: number): RallySession {
  if (session.status === 'idle') return session
  const restored = { ...session, id: session.id ?? crypto.randomUUID(), settingsSnapshot: session.settingsSnapshot ?? structuredClone(settings) }
  if (restored.status !== 'stopped') return { ...restored, resultSettingsInferred: session.resultSettingsInferred ?? !session.settingsSnapshot }
  if (restored.finalResult && restored.finalResultSource) return restored
  const endEvent = (session.eventLogs ?? []).filter(event => event.type === 'session-ended' &&
    typeof event.odoKm === 'number' && Number.isFinite(event.odoKm) && event.odoKm >= 0 &&
    session.stopMs !== null && Math.abs(event.atMs - session.stopMs) <= 1000)
    .sort((a, b) => b.atMs - a.atMs)[0]
  // Older V1.1 releases did not record provenance. Never silently overwrite a
  // frozen result; label it if its capture cannot be checked against the end event.
  if (restored.finalResult) return { ...restored,
    finalResultSource: endEvent && Math.abs(endEvent.odoKm! - restored.finalResult.distanceKm) < 1e-6 ? 'end-event' : 'legacy-unverified',
    resultSettingsInferred: session.resultSettingsInferred ?? !session.settingsSnapshot }
  const stopped = finishSession(restored, rawKm, settings, restored.stopMs ?? Date.now())
  return { ...stopped, finalResult: endEvent
    ? resultAtDistance(stopped, endEvent.odoKm!, stopped.settingsSnapshot!, stopped.stopMs!)
    : stopped.finalResult,
    finalResultSource: endEvent ? 'end-event' : 'legacy-estimate', resultSettingsInferred: !session.settingsSnapshot }
}

export function resultNotice(session: RallySession): string | null {
  if (session.status !== 'stopped') return null
  if (session.finalResultSource === 'legacy-estimate') return 'Estimated legacy result: no end-distance was recorded. The reconstruction may include later GPS travel; the final distance and timing are uncertain.'
  if (session.finalResultSource === 'legacy-unverified' || (session.finalResult && !session.finalResultSource)) return 'This frozen result came from an older release without verifiable capture information. Its values have been preserved.'
  if (session.resultSettingsInferred) return 'Distance was restored from the recorded end event or captured at completion. Historical timing uses inferred settings and may differ from the original chart or calibration.'
  return null
}
