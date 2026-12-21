import { useEffect, useMemo, useRef, useState } from 'react'
import type { GpsState, RallyEventLog, RallySession, RallySettings, SpeedSector, SftcLog, TcLog } from './types'
import { useGpsOdometer } from './hooks/useGpsOdometer'
import { useWakeLock } from './hooks/useWakeLock'
import { useStoredState } from './hooks/useStoredState'
import {
  deviationSeconds,
  effectiveSpeedKph,
  formatDeviation,
  formatDuration,
  formatElapsed,
  idealElapsedSecondsFromAnchor,
  nextSpeedChange,
  segmentAtDistance,
  segmentKind,
  sortSectors,
  totalRouteKm,
  validateSectors,
  validateSectorWarnings,
  zoneBasis
} from './lib/tsd'
import { ARCHIVE_KEY, GPS_KEY, archiveSession, loadJson, saveJson } from './lib/storage'
import { finishSession, restoreSession, resultNotice, runIsActive, sessionResult, startSession, tcOdoAdjustment } from './lib/session'
import { gpsQuality } from './lib/gps'
import SessionTools, { StorageStatus } from './SessionTools'
import OfflineStatus from './OfflineStatus'
import { appendRallyEvent, makeRallyEvent } from './lib/audit'
import SpeedChartImporter from './SpeedChartImporter'
import InstallAppButton from './InstallAppButton'
import './styles.css'

type Screen = 'setup' | 'rally' | 'controls'

// Keep V0.3 keys so an existing phone deployment retains its setup after upgrade.
const SETTINGS_KEY = 'tsd:settings:v03'
const SESSION_KEY = 'tsd:session:v03'

function localDateTimeValue(date = new Date(Date.now() + 5 * 60_000)) {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function timeInputValue(ms = Date.now()) {
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function restartMsFromClock(clockValue: string, tcHitMs: number): number | null {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(clockValue.trim())
  if (!match) return null

  const hours = Number(match[1])
  const minutes = Number(match[2])
  const seconds = Number(match[3] ?? 0)
  if (hours > 23 || minutes > 59 || seconds > 59) return null

  const tcDate = new Date(tcHitMs)
  const restart = new Date(
    tcDate.getFullYear(),
    tcDate.getMonth(),
    tcDate.getDate(),
    hours,
    minutes,
    seconds,
    0
  )

  // If a rally crosses midnight, a small clock time after a late-night TC belongs to the next day.
  if (restart.getTime() < tcHitMs && tcHitMs - restart.getTime() > 12 * 60 * 60 * 1000) {
    restart.setDate(restart.getDate() + 1)
  }

  return restart.getTime()
}

function effectiveTcHitMs(log: TcLog) {
  return log.officialHitMs ?? log.hitMs
}

function effectiveTcOdoKm(log: TcLog) {
  return log.officialOdoKm ?? log.odoKm
}

function effectiveTcDeviationSeconds(log: TcLog) {
  return log.officialDeviationSeconds ?? log.deviationSeconds
}

function editableClockMs(clockValue: string, referenceMs: number): number | null {
  const value = clockValue.trim()
  const colonMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value)
  const compactMatch = /^(\d{2})(\d{2})(\d{2})$/.exec(value)
  const match = colonMatch ?? compactMatch
  if (!match) return null

  const hours = Number(match[1])
  const minutes = Number(match[2])
  const seconds = Number(match[3] ?? 0)
  if (hours > 23 || minutes > 59 || seconds > 59) return null

  const reference = new Date(referenceMs)
  const candidates = [-1, 0, 1].map((dayOffset) => {
    const candidate = new Date(
      reference.getFullYear(),
      reference.getMonth(),
      reference.getDate() + dayOffset,
      hours,
      minutes,
      seconds,
      0
    )
    return candidate.getTime()
  })

  return candidates.reduce((best, candidate) =>
    Math.abs(candidate - referenceMs) < Math.abs(best - referenceMs) ? candidate : best
  )
}

const DEFAULT_SETTINGS: RallySettings = {
  startDateTime: localDateTimeValue(),
  calibrationFactor: 1,
  scratchSeconds: 0,
  sectors: [
    { id: crypto.randomUUID(), fromKm: 0, toKm: 5, speedKph: 30 },
    { id: crypto.randomUUID(), fromKm: 5, toKm: 10, speedKph: 40 },
    { id: crypto.randomUUID(), fromKm: 10, toKm: 15, speedKph: 35 }
  ]
}

const DEFAULT_SESSION: RallySession = {
  status: 'idle',
  startMs: null,
  stopMs: null,
  rawBaselineKm: 0,
  manualOffsetKm: 0,
  timingAnchorDistanceKm: 0,
  timingAnchorIdealElapsedSeconds: 0,
  tcCount: 0,
  tcLogs: [],
  sftcLogs: [],
  pendingRestartTcId: null,
  pendingSftcId: null,
  eventLogs: []
}

function App() {
  const [screen, setScreen] = useState<Screen>('setup')
  const [settings, setSettings] = useStoredState<RallySettings>(SETTINGS_KEY, () => loadJson(SETTINGS_KEY, DEFAULT_SETTINGS))
  const [session, setSession] = useStoredState<RallySession>(SESSION_KEY, () => restoreSession(loadJson(SESSION_KEY, DEFAULT_SESSION), settings, loadJson<Partial<GpsState>>(GPS_KEY, {}).rawDistanceKm ?? 0))
  const [nowMs, setNowMs] = useState(Date.now())
  const { gps, startGps, stopGps, retryGps, clearDistanceWarning, estimateRawDistanceAtMs } = useGpsOdometer()
  const activeRun = runIsActive(session)
  const runSettings = session.settingsSnapshot ?? settings
  const quality = gpsQuality(gps, nowMs)
  const wake = useWakeLock(session.status === 'armed' || session.status === 'running')
  const previousStationaryRef = useRef(gps.isStationary)

  const sortedSectors = useMemo(() => sortSectors(runSettings.sectors), [runSettings.sectors])
  const sectorErrors = useMemo(() => validateSectors(settings.sectors), [settings.sectors])
  const sectorWarnings = useMemo(() => validateSectorWarnings(settings.sectors), [settings.sectors])

  useEffect(() => {
    if (session.status === 'stopped') stopGps()
    else startGps()
  }, [startGps, stopGps, session.status])

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 100)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (session.status === 'armed' && session.startMs !== null && nowMs >= session.startMs) {
      setSession((current) => current.status === 'armed'
        ? {
            ...current,
            status: 'running',
            stopMs: null,
            rawBaselineKm: estimateRawDistanceAtMs(current.startMs!)?.rawDistanceKm ?? gps.rawDistanceKm,
            manualOffsetKm: 0,
            timingAnchorDistanceKm: 0,
            timingAnchorIdealElapsedSeconds: 0,
            tcCount: 0,
            tcLogs: [],
            sftcLogs: [],
            pendingRestartTcId: null,
            pendingSftcId: null,
            eventLogs: appendRallyEvent(
              current.eventLogs,
              makeRallyEvent('session-started', 'RALLY STARTED', 0, nowMs)
            )
          }
        : current)
    }
  }, [nowMs, session.status, session.startMs, gps.rawDistanceKm])

  useEffect(() => {
    const previous = previousStationaryRef.current
    if (previous === gps.isStationary) return
    previousStationaryRef.current = gps.isStationary
    if (session.status !== 'running') return

    const event = makeRallyEvent(
      gps.isStationary ? 'gps-stationary-on' : 'gps-stationary-off',
      gps.isStationary ? 'GPS STATIONARY LOCK' : 'GPS STATIONARY RELEASE',
      null
    )
    setSession((current) => current.status === 'running'
      ? { ...current, eventLogs: appendRallyEvent(current.eventLogs, event) }
      : current)
  }, [gps.isStationary, session.status])

  const measuredKm = Math.max(0, gps.rawDistanceKm - session.rawBaselineKm)
  const result = sessionResult(session, gps.rawDistanceKm, settings, nowMs)
  const { distanceKm: rallyDistanceKm, actualElapsedSeconds, idealElapsedSeconds, deltaSeconds } = result
  const currentSegment = segmentAtDistance(rallyDistanceKm, sortedSectors)
  const targetSpeed = currentSegment ? effectiveSpeedKph(currentSegment) : 0
  const nextChange = nextSpeedChange(rallyDistanceKm, sortedSectors)
  const routeKm = totalRouteKm(sortedSectors)
  const remainingKm = Math.max(0, routeKm - rallyDistanceKm)
  const tcLogs = session.tcLogs ?? []
  const sftcLogs = session.sftcLogs ?? []
  const eventLogs = session.eventLogs ?? []

  const newRunSession = (status: 'armed' | 'running', startMs: number, event: RallyEventLog) =>
    startSession(session, status, startMs, gps.rawDistanceKm, { ...settings, startDateTime: localDateTimeValue(new Date(startMs)) }, event)

  const mayStart = () => {
    if (session.status !== 'idle') {
      alert('End and archive the current run with RESET RUN / NEW SESSION before starting another.')
      return false
    }
    return true
  }

  const arm = () => {
    if (!mayStart()) return
    if (sectorErrors.length) {
      alert(sectorErrors[0])
      setScreen('setup')
      return
    }
    const startMs = new Date(settings.startDateTime).getTime()
    if (!Number.isFinite(startMs)) {
      alert('Set a valid official start date and time.')
      return
    }
    clearDistanceWarning()
    setSession(newRunSession('armed', startMs, makeRallyEvent('session-armed', 'START ARMED', 0)))
    setScreen('rally')
  }

  const startNow = () => {
    if (!mayStart()) return
    if (sectorErrors.length) {
      alert(sectorErrors[0])
      setScreen('setup')
      return
    }
    const startMs = Date.now()
    setSettings((current) => ({ ...current, startDateTime: localDateTimeValue(new Date(startMs)) }))
    clearDistanceWarning()
    setSession(newRunSession('running', startMs, makeRallyEvent('session-started', 'RALLY STARTED', 0, startMs)))
    setScreen('rally')
  }

  const resetRun = () => {
    if (!confirm('Archive this run and reset? Speed chart, scratch time and calibration will be kept.')) return
    const archived = session.status === 'idle' ? session : finishSession(session, gps.rawDistanceKm, settings, Date.now())
    if (!archiveSession(archived)) { alert('Could not save this run. Export a backup before resetting.'); return }
    setSession(DEFAULT_SESSION)
  }

  const endSession = () => {
    if (session.status !== 'running') return
    if (!confirm('End this rally session and freeze the session log?')) return
    const stopMs = Date.now()
    stopGps()
    setSession((current) => ({
      ...finishSession(current, gps.rawDistanceKm, settings, stopMs),
      pendingRestartTcId: null,
      pendingSftcId: null,
      eventLogs: appendRallyEvent(current.eventLogs, makeRallyEvent('session-ended', 'SESSION ENDED', rallyDistanceKm, stopMs))
    }))
  }

  const changeOdo = (deltaKm: number) => {
    const nextOdoKm = Math.max(0, rallyDistanceKm + deltaKm)
    setSession((current) => ({
      ...current,
      manualOffsetKm: current.manualOffsetKm + deltaKm,
      eventLogs: appendRallyEvent(
        current.eventLogs,
        makeRallyEvent('odo-adjusted', `ODO ${deltaKm > 0 ? '+' : '−'}${Math.round(Math.abs(deltaKm) * 1000)} m`, nextOdoKm)
      )
    }))
  }

  const setOdo = () => {
    const value = window.prompt('Set rally odometer (km)', rallyDistanceKm.toFixed(3))
    if (value === null) return
    const desiredKm = Number(value)
    if (!Number.isFinite(desiredKm) || desiredKm < 0) return
    const rawCorrectedKm = measuredKm * runSettings.calibrationFactor
    clearDistanceWarning()
    setSession((current) => ({
      ...current,
      manualOffsetKm: desiredKm - rawCorrectedKm,
      eventLogs: appendRallyEvent(current.eventLogs, makeRallyEvent('odo-set', `ODO SET TO ${desiredKm.toFixed(3)} km`, desiredKm))
    }))
  }

  const markTc = () => {
    if (session.status !== 'running' || session.startMs === null) return

    const hitMs = Date.now()
    const hitElapsedSeconds = Math.max(0, (hitMs - session.startMs) / 1000)
    const hitIdealElapsedSeconds = idealElapsedSecondsFromAnchor(
      rallyDistanceKm,
      sortedSectors,
      session.timingAnchorDistanceKm,
      session.timingAnchorIdealElapsedSeconds
    )
    const hitDeviationSeconds = deviationSeconds(hitElapsedSeconds, hitIdealElapsedSeconds)
    const point = gps.lastObservedPoint

    const log: TcLog = {
      id: crypto.randomUUID(),
      number: tcLogs.length + 1,
      hitMs,
      odoKm: rallyDistanceKm,
      deviationSeconds: hitDeviationSeconds,
      actualElapsedSeconds: hitElapsedSeconds,
      idealElapsedSeconds: hitIdealElapsedSeconds,
      scratchSeconds: runSettings.scratchSeconds,
      gpsAccuracyM: gps.accuracyM,
      lat: point?.lat ?? null,
      lon: point?.lon ?? null,
      officialRestartMs: null,
      scratchOverridden: false,
      previousAnchorDistanceKm: session.timingAnchorDistanceKm,
      previousAnchorIdealElapsedSeconds: session.timingAnchorIdealElapsedSeconds,
      capturedRawDistanceKm: gps.rawDistanceKm,
      calibrationFactorAtHit: runSettings.calibrationFactor,
      officialHitMs: null,
      officialOdoKm: null,
      officialRawDistanceKm: null,
      officialActualElapsedSeconds: null,
      officialIdealElapsedSeconds: null,
      officialDeviationSeconds: null,
      correctionMethod: null,
      correctionGpsAccuracyM: null,
      correctionLat: null,
      correctionLon: null
    }

    setSession((current) => ({
      ...current,
      timingAnchorDistanceKm: rallyDistanceKm,
      timingAnchorIdealElapsedSeconds: hitElapsedSeconds + runSettings.scratchSeconds,
      tcCount: (current.tcLogs?.length ?? current.tcCount) + 1,
      tcLogs: [...(current.tcLogs ?? []), log],
      pendingRestartTcId: log.id,
      eventLogs: appendRallyEvent(
        current.eventLogs,
        makeRallyEvent('tc-captured', `TC ${String(log.number).padStart(2, '0')} CAPTURED`, rallyDistanceKm, hitMs)
      )
    }))

    if ('vibrate' in navigator) navigator.vibrate?.(60)
  }

  const estimateTcOdoFromOfficialTime = (tcId: string, officialClockValue: string) => {
    const tc = tcLogs.find((log) => log.id === tcId)
    if (!tc) return null

    const officialHitMs = editableClockMs(officialClockValue, tc.hitMs)
    if (officialHitMs === null) return null

    const officialEstimate = estimateRawDistanceAtMs(officialHitMs)
    const capturedEstimate = tc.capturedRawDistanceKm === undefined
      ? estimateRawDistanceAtMs(tc.hitMs)
      : null
    const capturedRawDistanceKm = tc.capturedRawDistanceKm ?? capturedEstimate?.rawDistanceKm ?? null

    if (!officialEstimate || capturedRawDistanceKm === null) return null

    const calibrationAtHit = tc.calibrationFactorAtHit ?? runSettings.calibrationFactor
    const odoKm = Math.max(
      0,
      tc.odoKm + (officialEstimate.rawDistanceKm - capturedRawDistanceKm) * calibrationAtHit
    )

    return { odoKm, officialHitMs, estimate: officialEstimate }
  }

  const updateTcCorrection = (
    tcId: string,
    officialClockValue: string,
    correctedOdoKm: number,
    odoSource: 'gps-auto' | 'manual'
  ) => {
    if (session.startMs === null || session.status === 'stopped') return

    const tcIndex = tcLogs.findIndex((log) => log.id === tcId)
    if (tcIndex < 0) return

    const tc = tcLogs[tcIndex]
    const officialHitMs = editableClockMs(officialClockValue, tc.hitMs)
    if (officialHitMs === null) {
      alert('Enter a valid TC time as HH:MM:SS.')
      return
    }
    if (!Number.isFinite(correctedOdoKm) || correctedOdoKm < 0) {
      alert('Enter a valid TC odometer.')
      return
    }

    const autoSuggestion = estimateTcOdoFromOfficialTime(tcId, officialClockValue)

    const previousAnchorDistanceKm = tc.previousAnchorDistanceKm ?? 0
    const previousAnchorIdealElapsedSeconds = tc.previousAnchorIdealElapsedSeconds ?? 0
    const officialActualElapsedSeconds = Math.max(0, (officialHitMs - session.startMs) / 1000)
    const officialIdealElapsedSeconds = idealElapsedSecondsFromAnchor(
      correctedOdoKm,
      sortedSectors,
      previousAnchorDistanceKm,
      previousAnchorIdealElapsedSeconds
    )
    const officialDeviationSeconds = deviationSeconds(officialActualElapsedSeconds, officialIdealElapsedSeconds)
    const isLatestTc = tcIndex === tcLogs.length - 1
    const effectiveOdoSource: 'gps-auto' | 'manual' = odoSource === 'gps-auto' && autoSuggestion ? 'gps-auto' : 'manual'
    const odoAdjustment = tcOdoAdjustment(tc, correctedOdoKm, autoSuggestion?.odoKm ?? null, effectiveOdoSource)
    const correctionEvent = makeRallyEvent(
      'tc-corrected',
      `TC ${String(tc.number).padStart(2, '0')} CORRECTED · ${effectiveOdoSource === 'gps-auto' ? 'GPS AUTO ODO' : 'MANUAL ODO'}`,
      correctedOdoKm
    )

    setSession((current) => {
      const nextLogs = (current.tcLogs ?? []).map((log) => log.id === tcId
        ? {
            ...log,
            officialHitMs,
            officialOdoKm: correctedOdoKm,
            officialRawDistanceKm: autoSuggestion?.estimate.rawDistanceKm ?? null,
            officialActualElapsedSeconds,
            officialIdealElapsedSeconds,
            officialDeviationSeconds,
            correctionMethod: autoSuggestion?.estimate.method ?? null,
            correctionGpsAccuracyM: autoSuggestion?.estimate.accuracyM ?? null,
            correctionLat: autoSuggestion?.estimate.lat ?? null,
            correctionLon: autoSuggestion?.estimate.lon ?? null,
            odoCorrectionSource: effectiveOdoSource,
            liveOdoAdjustmentKm: isLatestTc ? odoAdjustment.adjustment : log.liveOdoAdjustmentKm
          }
        : log)

      if (!isLatestTc) return { ...current, tcLogs: nextLogs, eventLogs: appendRallyEvent(current.eventLogs, correctionEvent) }

      const liveAnchorIdealElapsedSeconds = tc.officialRestartMs
        ? Math.max(0, (tc.officialRestartMs - session.startMs!) / 1000)
        : officialActualElapsedSeconds + tc.scratchSeconds

      return {
        ...current,
        tcLogs: nextLogs,
        manualOffsetKm: current.manualOffsetKm + odoAdjustment.offsetDelta,
        timingAnchorDistanceKm: correctedOdoKm,
        timingAnchorIdealElapsedSeconds: liveAnchorIdealElapsedSeconds,
        eventLogs: appendRallyEvent(current.eventLogs, correctionEvent)
      }
    })

    if ('vibrate' in navigator) navigator.vibrate?.(40)
  }

  const applyOfficialRestart = (tcId: string, clockValue: string) => {
    if (session.status !== 'running' || session.startMs === null) return

    const tc = tcLogs.find((log) => log.id === tcId)
    if (!tc) return

    const tcArrivalMs = effectiveTcHitMs(tc)
    const restartMs = restartMsFromClock(clockValue, tcArrivalMs)
    if (restartMs === null) {
      alert('Enter a valid official restart time.')
      return
    }
    if (restartMs < tcArrivalMs) {
      alert('Official restart time cannot be before the TC arrival time.')
      return
    }

    const anchorElapsedSeconds = Math.max(0, (restartMs - session.startMs) / 1000)

    setSession((current) => ({
      ...current,
      timingAnchorDistanceKm: effectiveTcOdoKm(tc),
      timingAnchorIdealElapsedSeconds: anchorElapsedSeconds,
      pendingRestartTcId: null,
      tcLogs: (current.tcLogs ?? []).map((log) => log.id === tcId
        ? { ...log, officialRestartMs: restartMs, scratchOverridden: true }
        : log),
      eventLogs: appendRallyEvent(
        current.eventLogs,
        makeRallyEvent('tc-restart', `TC ${String(tc.number).padStart(2, '0')} OFFICIAL RESTART APPLIED`, effectiveTcOdoKm(tc))
      )
    }))

    if ('vibrate' in navigator) navigator.vibrate?.([70, 40, 70])
  }

  const dismissRestartOption = () => {
    setSession((current) => ({ ...current, pendingRestartTcId: null }))
  }

  const markSftc = () => {
    if (session.status !== 'running' || session.startMs === null) return

    const hitMs = Date.now()
    const hitElapsedSeconds = Math.max(0, (hitMs - session.startMs) / 1000)
    const hitIdealElapsedSeconds = idealElapsedSecondsFromAnchor(
      rallyDistanceKm,
      sortedSectors,
      session.timingAnchorDistanceKm,
      session.timingAnchorIdealElapsedSeconds
    )
    const hitDeviationSeconds = deviationSeconds(hitElapsedSeconds, hitIdealElapsedSeconds)
    const point = gps.lastObservedPoint
    const cardTimeMs = Math.floor((session.startMs + hitIdealElapsedSeconds * 1000) / 1000) * 1000

    const log: SftcLog = {
      id: crypto.randomUUID(),
      number: sftcLogs.length + 1,
      hitMs,
      cardTimeMs,
      odoKm: rallyDistanceKm,
      deviationSeconds: hitDeviationSeconds,
      actualElapsedSeconds: hitElapsedSeconds,
      idealElapsedSeconds: hitIdealElapsedSeconds,
      gpsAccuracyM: gps.accuracyM,
      lat: point?.lat ?? null,
      lon: point?.lon ?? null
    }

    setSession((current) => ({
      ...current,
      sftcLogs: [...(current.sftcLogs ?? []), log],
      pendingSftcId: log.id,
      eventLogs: appendRallyEvent(
        current.eventLogs,
        makeRallyEvent('sftc-captured', `SFTC ${String(log.number).padStart(2, '0')} CAPTURED`, rallyDistanceKm, hitMs)
      )
    }))

    if ('vibrate' in navigator) navigator.vibrate?.([60, 40, 60])
  }

  const dismissSftc = () => {
    setSession((current) => ({ ...current, pendingSftcId: null }))
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <div className="eyebrow">TSD RALLY V1.1.2</div>
          <div className="brand">RALLY COMPUTER</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <InstallAppButton />
          <div className={`gps-pill ${quality === 'LIVE' ? 'good' : 'poor'}`}>
            GPS {quality}{quality === 'LIVE' && gps.accuracyM !== null ? ` ${Math.round(gps.accuracyM)}m` : ''}
          </div>
        </div>
      </header>

      <nav className="nav-tabs" aria-label="Main screens">
        <button className={screen === 'setup' ? 'active' : ''} onClick={() => setScreen('setup')}>SETUP</button>
        <button className={screen === 'rally' ? 'active' : ''} onClick={() => setScreen('rally')}>RALLY</button>
        <button className={screen === 'controls' ? 'active' : ''} onClick={() => setScreen('controls')}>CONTROLS</button>
      </nav>

      <StorageStatus />
      <OfflineStatus active={activeRun} quiet={screen === 'rally' && activeRun} />
      {session.status !== 'stopped' && quality !== 'LIVE' && <div className="warning-box" role="status">
        GPS {quality.toLowerCase()}. Distance and timing may be incomplete. <button className="small-button" onClick={retryGps}>RETRY GPS</button>
      </div>}
      {gps.distanceUncertain && session.status === 'running' && <div className="warning-box" role="alert">
        GPS tracking was interrupted. Distance during the gap was not measured. Use SET ODO at a trusted roadbook distance.
      </div>}
      {screen === 'setup' && session.status !== 'idle' && <div className="warning-box">
        {activeRun ? 'This run keeps its original chart and calibration. Setup edits apply to the next run.' : 'Completed results are frozen. Archive this run with NEW SESSION before starting another.'}
      </div>}
      {screen === 'setup' && (
        <SetupScreen
          settings={settings}
          startDisabled={session.status !== 'idle'}
          setSettings={setSettings}
          errors={sectorErrors}
          warnings={sectorWarnings}
          gpsError={gps.error}
          arm={arm}
          startNow={startNow}
        />
      )}

      {screen === 'rally' && (
        <RallyScreen
          resultWarning={resultNotice(session)}
          status={session.status}
          startMs={session.startMs}
          stopMs={session.stopMs}
          nowMs={nowMs}
          deltaSeconds={deltaSeconds}
          targetSpeed={targetSpeed}
          currentSegment={currentSegment}
          rallyDistanceKm={rallyDistanceKm}
          remainingKm={remainingKm}
          nextChange={nextChange}
          actualElapsedSeconds={actualElapsedSeconds}
          idealElapsedSeconds={idealElapsedSeconds}
          gpsSpeedKph={quality === 'LIVE' ? gps.speedKph : null}
          gpsEnabled={quality === 'LIVE'}
          gpsError={gps.error}
          wakeHeld={wake.held}
          wakeSupported={wake.supported}
          tcLogs={tcLogs}
          sftcLogs={sftcLogs}
          eventLogs={eventLogs}
          pendingRestartTcId={session.pendingRestartTcId ?? null}
          pendingSftcId={session.pendingSftcId ?? null}
          arm={arm}
          startNow={startNow}
          endSession={endSession}
          resetRun={resetRun}
          changeOdo={changeOdo}
          setOdo={setOdo}
          markTc={markTc}
          markSftc={markSftc}
          applyOfficialRestart={applyOfficialRestart}
          dismissRestartOption={dismissRestartOption}
          dismissSftc={dismissSftc}
        />
      )}

      {screen === 'controls' && (
        <ControlsScreen
          readOnly={session.status === 'stopped'}
          tcLogs={tcLogs}
          sftcLogs={sftcLogs}
          estimateTcOdo={estimateTcOdoFromOfficialTime}
          updateTcCorrection={updateTcCorrection}
        />
      )}

      {screen !== 'rally' && <SessionTools session={session} result={result} settings={settings} onRestore={(nextSettings, restored, archives) => {
        if (runIsActive(session)) return
        if (!archiveSession(session)) { alert('Could not archive the current run. Export a backup first.'); return }
        const existing = loadJson<RallySession[]>(ARCHIVE_KEY, [])
        const merged = new Map([...existing, ...archives].map(run => [run.id ?? String(run.startMs), run]))
        if (!saveJson(ARCHIVE_KEY, [...merged.values()])) { alert('Could not restore the archive.'); return }
        const closed = restored.status === 'idle' ? restored : restoreSession({ ...restored, status: 'stopped', stopMs: restored.stopMs ?? Date.now() }, nextSettings,
          restored.rawBaselineKm + Math.max(0, (restored.finalResult?.distanceKm ?? 0) - restored.manualOffsetKm) / (restored.settingsSnapshot ?? nextSettings).calibrationFactor)
        setSettings(nextSettings)
        setSession(closed)
      }} />}
      <footer className={`footer-note ${screen === 'rally' ? 'rally-footer' : ''}`}>Roadbook distance is the master reference. Correct the odometer whenever you have a trusted distance.</footer>
    </div>
  )
}

type SetupProps = {
  startDisabled: boolean
  settings: RallySettings
  setSettings: React.Dispatch<React.SetStateAction<RallySettings>>
  errors: string[]
  warnings: string[]
  gpsError: string | null
  arm: () => void
  startNow: () => void
}

function SetupScreen({ startDisabled, settings, setSettings, errors, warnings, gpsError, arm, startNow }: SetupProps) {
  const [officialKm, setOfficialKm] = useState('5.000')
  const [measuredKm, setMeasuredKm] = useState('5.000')

  const updateSegment = (id: string, patch: Partial<SpeedSector>) => {
    setSettings((current) => ({
      ...current,
      sectors: current.sectors.map((segment) => {
        if (segment.id !== id) return segment
        const next = { ...segment, ...patch }
        if (segmentKind(next) === 'speed' && next.sourceBasis === 'time') {
          const distanceKm = Math.max(0, next.toKm - next.fromKm)
          const durationSeconds = Math.max(0, next.sourceDurationSeconds ?? 0)
          next.speedKph = durationSeconds > 0 ? (distanceKm / durationSeconds) * 3600 : 0
        }
        return next
      })
    }))
  }

  const updateNumber = (id: string, field: 'fromKm' | 'toKm' | 'speedKph', value: string) => {
    updateSegment(id, { [field]: Number(value) })
  }

  const revealNewEntry = (id: string) => {
    // Wait for React to render the new row, then keep the navigator at the latest entry.
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const entry = document.getElementById(`chart-entry-${id}`)
        entry?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        const input = entry?.querySelector<HTMLInputElement>('[data-new-entry-focus="true"]')
        input?.focus()
        input?.select()
      })
    })
  }

  const addSector = () => {
    const id = crypto.randomUUID()
    setSettings((current) => {
      const sorted = sortSectors(current.sectors)
      const last = sorted[sorted.length - 1]
      const from = last?.toKm ?? 0
      return {
        ...current,
        sectors: [...sorted, { id, fromKm: from, toKm: from + 5, speedKph: 30, kind: 'speed' }]
      }
    })
    revealNewEntry(id)
  }

  const addNextSpeedOnEnter = (event: React.KeyboardEvent<HTMLInputElement>, segmentId: string) => {
    if (event.key !== 'Enter') return
    event.preventDefault()

    const sorted = sortSectors(settings.sectors)
    const index = sorted.findIndex((segment) => segment.id === segmentId)
    if (index !== sorted.length - 1) {
      const next = sorted[index + 1]
      const nextEntry = next ? document.getElementById(`chart-entry-${next.id}`) : null
      nextEntry?.querySelector<HTMLInputElement>('[data-new-entry-focus="true"]')?.focus()
      return
    }

    addSector()
  }

  const addTimeSector = () => {
    const id = crypto.randomUUID()
    setSettings((current) => {
      const sorted = sortSectors(current.sectors)
      const last = sorted[sorted.length - 1]
      const from = last?.toKm ?? 0
      const to = from + 1
      const durationSeconds = 60
      return {
        ...current,
        sectors: [...sorted, {
          id,
          fromKm: from,
          toKm: to,
          speedKph: ((to - from) / durationSeconds) * 3600,
          kind: 'speed',
          sourceBasis: 'time',
          sourceDurationSeconds: durationSeconds
        }]
      }
    })
    revealNewEntry(id)
  }

  const addNextTimeOnEnter = (event: React.KeyboardEvent<HTMLInputElement>, segmentId: string) => {
    if (event.key !== 'Enter') return
    event.preventDefault()

    const sorted = sortSectors(settings.sectors)
    const index = sorted.findIndex((segment) => segment.id === segmentId)
    if (index !== sorted.length - 1) {
      const next = sorted[index + 1]
      const nextEntry = next ? document.getElementById(`chart-entry-${next.id}`) : null
      nextEntry?.querySelector<HTMLInputElement>('[data-new-entry-focus="true"]')?.focus()
      return
    }

    addTimeSector()
  }

  const addZone = () => {
    const id = crypto.randomUUID()
    setSettings((current) => {
      const sorted = sortSectors(current.sectors)
      const last = sorted[sorted.length - 1]
      const from = last?.toKm ?? 0
      return {
        ...current,
        sectors: [...sorted, {
          id,
          fromKm: from,
          toKm: from + 2,
          speedKph: 20,
          kind: 'zone',
          zoneType: undefined,
          zoneBasis: 'speed',
          zoneDurationSeconds: 120
        }]
      }
    })
    revealNewEntry(id)
  }

  const removeSector = (id: string) => {
    setSettings((current) => ({ ...current, sectors: current.sectors.filter((segment) => segment.id !== id) }))
  }

  const setZoneMinutes = (segment: SpeedSector, minutes: number) => {
    const secondsPart = Math.max(0, segment.zoneDurationSeconds ?? 0) % 60
    updateSegment(segment.id, { zoneDurationSeconds: Math.max(0, Math.round(minutes)) * 60 + secondsPart })
  }

  const setZoneSecondsPart = (segment: SpeedSector, secondsPart: number) => {
    const minutes = Math.floor(Math.max(0, segment.zoneDurationSeconds ?? 0) / 60)
    updateSegment(segment.id, { zoneDurationSeconds: minutes * 60 + Math.max(0, Math.min(59, Math.round(secondsPart))) })
  }

  const setTimeMinutes = (segment: SpeedSector, minutes: number) => {
    const secondsPart = Math.max(0, segment.sourceDurationSeconds ?? 0) % 60
    updateSegment(segment.id, { sourceDurationSeconds: Math.max(0, Math.round(minutes)) * 60 + secondsPart })
  }

  const setTimeSecondsPart = (segment: SpeedSector, secondsPart: number) => {
    const minutes = Math.floor(Math.max(0, segment.sourceDurationSeconds ?? 0) / 60)
    updateSegment(segment.id, { sourceDurationSeconds: minutes * 60 + Math.max(0, Math.min(59, Math.round(secondsPart))) })
  }

  const setScratchMinutes = (minutes: number) => {
    const secondsPart = settings.scratchSeconds % 60
    setSettings((current) => ({ ...current, scratchSeconds: Math.max(0, Math.round(minutes)) * 60 + secondsPart }))
  }

  const setScratchSecondsPart = (secondsPart: number) => {
    const minutes = Math.floor(settings.scratchSeconds / 60)
    setSettings((current) => ({ ...current, scratchSeconds: minutes * 60 + Math.max(0, Math.min(59, Math.round(secondsPart))) }))
  }

  const calculateCalibration = () => {
    const official = Number(officialKm)
    const measured = Number(measuredKm)
    if (!Number.isFinite(official) || !Number.isFinite(measured) || !(official > 0) || !(measured > 0)) return
    setSettings((current) => ({ ...current, calibrationFactor: official / measured }))
  }

  const orderedSectors = sortSectors(settings.sectors)
  const chartRouteKm = totalRouteKm(orderedSectors)
  const chartReady = orderedSectors.length > 0 && errors.length === 0

  return (
    <main className="content setup-screen">
      <section className="panel start-panel">
        <h2>START</h2>
        <label>Official start time
          <input type="datetime-local" step="1" value={settings.startDateTime} onChange={(e) => setSettings((s) => ({ ...s, startDateTime: e.target.value }))} />
        </label>
        <div className="launch-row">
          <button className="primary-button" disabled={startDisabled} onClick={arm}>ARM START</button>
          <button className="secondary-button" disabled={startDisabled} onClick={startNow}>START NOW</button>
        </div>
      </section>

      <section className="panel speed-chart-panel">
        <div className="section-head">
          <h2>SPEED CHART</h2>
        </div>
        <p className="section-copy">Import a photo or PDF first. Verify the imported chart against the original, or enter SPEED, TIME or DZ/FZ rows manually.</p>

        <SpeedChartImporter
          onLoad={(sectors) => setSettings((current) => ({ ...current, sectors }))}
        />

        <div className={`chart-status-strip ${chartReady ? 'ready' : 'attention'}`}>
          <span><strong>{orderedSectors.length}</strong> ENTRIES</span>
          <span><strong>{chartRouteKm.toFixed(3)}</strong> KM</span>
          <b>{chartReady ? (warnings.length ? `${warnings.length} WARN` : 'READY') : 'CHECK'}</b>
        </div>

        {orderedSectors.map((segment, index) => segmentKind(segment) === 'zone' ? (
          <div className="zone-entry" id={`chart-entry-${segment.id}`} key={segment.id}>
            <div className="zone-entry-head">
              <div className="zone-title-row">
                <label>ZONE TYPE<select aria-label={`Entry ${index + 1} zone type`} value={segment.zoneType ?? ''} onChange={e => updateSegment(segment.id, { zoneType: e.target.value === 'DZ' ? 'DZ' : e.target.value === 'FZ' ? 'FZ' : undefined })}><option value="">SELECT DZ / FZ</option><option value="DZ">DZ</option><option value="FZ">FZ</option></select></label>
              </div>
              <button className="delete-text-button" onClick={() => removeSector(segment.id)}>REMOVE</button>
            </div>

            <div className="zone-distance-grid">
              <label>FROM km<input inputMode="decimal" type="number" step="0.001" value={segment.fromKm} onChange={(e) => updateNumber(segment.id, 'fromKm', e.target.value)} /></label>
              <label>TO km<input data-new-entry-focus="true" inputMode="decimal" type="number" step="0.001" value={segment.toKm} onChange={(e) => updateNumber(segment.id, 'toKm', e.target.value)} /></label>
            </div>

            <div className="zone-basis-toggle">
              <button className={zoneBasis(segment) === 'speed' ? 'active' : ''} onClick={() => updateSegment(segment.id, { zoneBasis: 'speed' })}>SPEED</button>
              <button className={zoneBasis(segment) === 'time' ? 'active' : ''} onClick={() => updateSegment(segment.id, { zoneBasis: 'time' })}>TIME</button>
            </div>

            {zoneBasis(segment) === 'speed' ? (
              <label className="zone-value-field">ZONE SPEED km/h
                <input inputMode="decimal" type="number" step="0.1" value={segment.speedKph} onChange={(e) => updateNumber(segment.id, 'speedKph', e.target.value)} onKeyDown={(e) => addNextSpeedOnEnter(e, segment.id)} />
              </label>
            ) : (
              <div className="zone-time-fields">
                <label>MIN<input type="number" min="0" step="1" value={Math.floor(Math.max(0, segment.zoneDurationSeconds ?? 0) / 60)} onChange={(e) => setZoneMinutes(segment, Number(e.target.value))} /></label>
                <label>SEC<input type="number" min="0" max="59" step="1" value={Math.max(0, segment.zoneDurationSeconds ?? 0) % 60} onChange={(e) => setZoneSecondsPart(segment, Number(e.target.value))} onKeyDown={(e) => addNextSpeedOnEnter(e, segment.id)} /></label>
              </div>
            )}
          </div>
        ) : segment.sourceBasis === 'time' ? (
          <div className="time-entry" id={`chart-entry-${segment.id}`} key={segment.id}>
            <div className="time-entry-head">
              <div className="time-title-row">
                <strong>TIME {String(index + 1).padStart(2, '0')}</strong>
                <span>{segment.speedKph > 0 ? `${segment.speedKph.toFixed(2)} km/h derived` : 'derived speed —'}</span>
              </div>
              <button className="delete-text-button" onClick={() => removeSector(segment.id)}>REMOVE</button>
            </div>
            <div className="time-distance-grid">
              <label>FROM km<input inputMode="decimal" type="number" step="0.001" value={segment.fromKm} onChange={(e) => updateNumber(segment.id, 'fromKm', e.target.value)} /></label>
              <label>TO km<input data-new-entry-focus="true" inputMode="decimal" type="number" step="0.001" value={segment.toKm} onChange={(e) => updateNumber(segment.id, 'toKm', e.target.value)} /></label>
            </div>
            <div className="time-duration-fields">
              <label>MIN<input type="number" min="0" step="1" value={Math.floor(Math.max(0, segment.sourceDurationSeconds ?? 0) / 60)} onChange={(e) => setTimeMinutes(segment, Number(e.target.value))} /></label>
              <label>SEC<input type="number" min="0" max="59" step="1" value={Math.max(0, segment.sourceDurationSeconds ?? 0) % 60} onChange={(e) => setTimeSecondsPart(segment, Number(e.target.value))} onKeyDown={(e) => addNextTimeOnEnter(e, segment.id)} /></label>
            </div>
          </div>
        ) : (
          <div className="speed-entry" id={`chart-entry-${segment.id}`} key={segment.id}>
            <div className="speed-entry-label">SPEED {String(index + 1).padStart(2, '0')}</div>
            <div className="sector-row">
              <label>FROM km<input inputMode="decimal" type="number" step="0.001" value={segment.fromKm} onChange={(e) => updateNumber(segment.id, 'fromKm', e.target.value)} /></label>
              <label>TO km<input data-new-entry-focus="true" inputMode="decimal" type="number" step="0.001" value={segment.toKm} onChange={(e) => updateNumber(segment.id, 'toKm', e.target.value)} /></label>
              <label>AVG km/h<input inputMode="decimal" type="number" step="0.1" value={segment.speedKph} onChange={(e) => updateNumber(segment.id, 'speedKph', e.target.value)} onKeyDown={(e) => addNextSpeedOnEnter(e, segment.id)} /></label>
              <button className="delete-button" aria-label="Delete speed entry" onClick={() => removeSector(segment.id)}>×</button>
            </div>
          </div>
        ))}

        <div className="chart-add-buttons">
          <button className="small-button" onClick={addSector}>+ SPEED</button>
          <button className="small-button time-add" onClick={addTimeSector}>+ TIME</button>
          <button className="small-button zone-add" onClick={addZone}>+ DZ/FZ</button>
        </div>

        {errors.length > 0 && <div className="error-box">{errors.map((error) => <div key={error}>{error}</div>)}</div>}
        {errors.length === 0 && warnings.length > 0 && (
          <div className="warning-box">
            <strong>CHECK WARNINGS — CHART REMAINS LOADABLE</strong>
            {warnings.map((warning) => <div key={warning}>{warning}</div>)}
          </div>
        )}
      </section>

      <section className="panel scratch-panel">
        <h2>TC SCRATCH TIME</h2>
        <div className="scratch-fields">
          <label>MIN
            <input type="number" min="0" step="1" value={Math.floor(settings.scratchSeconds / 60)} onChange={(e) => setScratchMinutes(Number(e.target.value))} />
          </label>
          <label>SEC
            <input type="number" min="0" max="59" step="1" value={settings.scratchSeconds % 60} onChange={(e) => setScratchSecondsPart(Number(e.target.value))} />
          </label>
        </div>
      </section>

      <details className="panel calibration-panel">
        <summary>ODOMETER CALIBRATION <span>OPTIONAL</span></summary>
        <div className="two-col">
          <label>Official km<input type="number" step="0.001" value={officialKm} onChange={(e) => setOfficialKm(e.target.value)} /></label>
          <label>GPS measured km<input type="number" step="0.001" value={measuredKm} onChange={(e) => setMeasuredKm(e.target.value)} /></label>
        </div>
        <button className="secondary-button full-button" onClick={calculateCalibration}>CALCULATE</button>
        <div className="factor-line">FACTOR <strong>{settings.calibrationFactor.toFixed(6)}</strong></div>
      </details>

      {gpsError && <div className="error-box">GPS: {gpsError}. Location starts automatically; allow precise location in the browser/app settings.</div>}
    </main>
  )
}

type RallyScreenProps = {
  resultWarning: string | null
  status: RallySession['status']
  startMs: number | null
  stopMs: number | null
  nowMs: number
  deltaSeconds: number
  targetSpeed: number
  currentSegment: SpeedSector | null
  rallyDistanceKm: number
  remainingKm: number
  nextChange: ReturnType<typeof nextSpeedChange>
  actualElapsedSeconds: number
  idealElapsedSeconds: number
  gpsSpeedKph: number | null
  gpsEnabled: boolean
  gpsError: string | null
  wakeHeld: boolean
  wakeSupported: boolean
  tcLogs: TcLog[]
  sftcLogs: SftcLog[]
  eventLogs: RallyEventLog[]
  pendingRestartTcId: string | null
  pendingSftcId: string | null
  arm: () => void
  startNow: () => void
  endSession: () => void
  resetRun: () => void
  changeOdo: (deltaKm: number) => void
  setOdo: () => void
  markTc: () => void
  markSftc: () => void
  applyOfficialRestart: (tcId: string, clockValue: string) => void
  dismissRestartOption: () => void
  dismissSftc: () => void
}

function timingState(seconds: number) {
  if (seconds > 0.8) return 'LATE'
  if (seconds < -0.8) return 'EARLY'
  return 'ON TIME'
}

function clockTime(ms: number | null) {
  if (ms === null) return '—'
  return new Date(ms).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function RallyScreen(props: RallyScreenProps) {
  const {
    status, startMs, stopMs, nowMs, deltaSeconds, targetSpeed, currentSegment, rallyDistanceKm, remainingKm, nextChange,
    actualElapsedSeconds, idealElapsedSeconds, gpsSpeedKph, gpsEnabled, gpsError, wakeHeld, wakeSupported, tcLogs, sftcLogs, eventLogs,
    pendingRestartTcId, pendingSftcId, arm, startNow, endSession, resetRun, changeOdo, setOdo, markTc, markSftc,
    applyOfficialRestart, dismissRestartOption, dismissSftc
  } = props

  const activeTcLog = pendingRestartTcId ? (tcLogs.find((log) => log.id === pendingRestartTcId) ?? null) : null
  const activeSftcLog = pendingSftcId ? (sftcLogs.find((log) => log.id === pendingSftcId) ?? null) : null
  const [restartTime, setRestartTime] = useState('')

  useEffect(() => {
    if (activeTcLog) setRestartTime(timeInputValue())
  }, [activeTcLog?.id])

  const waitingSeconds = status === 'armed' && startMs ? Math.max(0, (startMs - nowMs) / 1000) : 0
  const timingClass = deltaSeconds > 0.8 ? 'late' : deltaSeconds < -0.8 ? 'early' : 'on-time'
  const stateLabel = timingState(deltaSeconds)
  const inZone = currentSegment !== null && segmentKind(currentSegment) === 'zone'
  const currentZoneBasis = currentSegment ? zoneBasis(currentSegment) : 'speed'

  if (status === 'idle') {
    return (
      <main className="content rally-empty">
        <div className="empty-card">
          <div className="eyebrow">RALLY COMPUTER READY</div>
          <h1>Set the speed chart, then arm the start.</h1>
          <button className="primary-button" onClick={arm}>ARM START</button>
          <button className="secondary-button" onClick={startNow}>START NOW</button>
        </div>
      </main>
    )
  }

  if (status === 'stopped') {
    return (
      <main className="content session-log-screen">
        <section className="panel session-summary">
          <div className="eyebrow">SESSION COMPLETE</div>
          <h1>SESSION LOG</h1>
          {props.resultWarning && <p className="warning-box" role="status">{props.resultWarning}</p>}
          <div className="summary-grid">
            <div><span>DISTANCE</span><strong>{rallyDistanceKm.toFixed(3)}</strong><small>km</small></div>
            <div><span>ELAPSED</span><strong>{formatElapsed(actualElapsedSeconds)}</strong></div>
            <div><span>CONTROLS</span><strong>{tcLogs.length} / {sftcLogs.length}</strong><small>TC / SFTC</small></div>
            <div><span>FINAL</span><strong>{formatDeviation(deltaSeconds)}</strong><small>{stateLabel}</small></div>
          </div>
          <div className="session-times"><span>START {clockTime(startMs)}</span><span>END {clockTime(stopMs)}</span></div>
        </section>

        <section className="panel tc-log-panel">
          <h2>TIME CONTROLS</h2>
          {tcLogs.length === 0 ? (
            <p className="empty-log">No TCs were marked in this session.</p>
          ) : tcLogs.map((log) => (
            <div className="tc-log-row" key={log.id}>
              <div className="tc-log-number">TC {String(log.number).padStart(2, '0')}</div>
              <div><span>{log.officialOdoKm !== null && log.officialOdoKm !== undefined ? 'AUTO ODO' : 'ODO'}</span><strong>{effectiveTcOdoKm(log).toFixed(3)} km</strong></div>
              <div><span>{log.officialHitMs ? 'OFFICIAL TIME' : 'TIME'}</span><strong>{clockTime(effectiveTcHitMs(log))}</strong></div>
              <div><span>STATUS</span><strong>{formatDeviation(effectiveTcDeviationSeconds(log))} {timingState(effectiveTcDeviationSeconds(log))}</strong></div>
              {log.officialHitMs && (
                <div><span>ORIGINAL CAPTURE</span><strong>{clockTime(log.hitMs)} · {log.odoKm.toFixed(3)} km</strong></div>
              )}
              <div>
                <span>{log.officialRestartMs ? 'RESTART' : 'SCRATCH'}</span>
                <strong>{log.officialRestartMs ? `${clockTime(log.officialRestartMs)} · SCRATCH OVERRIDDEN` : formatDuration(log.scratchSeconds)}</strong>
              </div>
              <div><span>GPS</span><strong>{log.gpsAccuracyM === null ? '—' : `${Math.round(log.gpsAccuracyM)} m`}</strong></div>
            </div>
          ))}
        </section>

        <section className="panel tc-log-panel">
          <h2>SELF TIME CONTROLS</h2>
          {sftcLogs.length === 0 ? (
            <p className="empty-log">No SFTCs were marked in this session.</p>
          ) : sftcLogs.map((log) => (
            <div className="tc-log-row" key={log.id}>
              <div className="tc-log-number">SFTC {String(log.number).padStart(2, '0')}</div>
              <div><span>ODO</span><strong>{log.odoKm.toFixed(3)} km</strong></div>
              <div><span>WRITE</span><strong>{clockTime(log.cardTimeMs)}</strong></div>
              <div><span>ACTUAL</span><strong>{clockTime(log.hitMs)}</strong></div>
              <div><span>STATUS</span><strong>{formatDeviation(log.deviationSeconds)} {timingState(log.deviationSeconds)}</strong></div>
              <div><span>GPS</span><strong>{log.gpsAccuracyM === null ? '—' : `${Math.round(log.gpsAccuracyM)} m`}</strong></div>
            </div>
          ))}
        </section>

        <section className="panel audit-log-panel">
          <h2>EVENT HISTORY</h2>
          {eventLogs.length === 0 ? (
            <p className="empty-log">No audit events recorded.</p>
          ) : eventLogs.map((event) => (
            <div className="audit-row" key={event.id}>
              <time>{clockTime(event.atMs)}</time>
              <div>
                <strong>{event.message}</strong>
                {event.odoKm !== null && event.odoKm !== undefined && <span>{event.odoKm.toFixed(3)} km</span>}
              </div>
            </div>
          ))}
        </section>

        <button className="primary-button full-button" onClick={resetRun}>NEW SESSION</button>
      </main>
    )
  }

  const nextLabel = nextChange
    ? nextChange.nextKind === 'zone'
      ? nextChange.nextZoneBasis === 'time'
        ? `${nextChange.nextZoneType} ${formatDuration(nextChange.nextZoneDurationSeconds ?? 0)}`
        : `${nextChange.nextZoneType} ${nextChange.nextSpeedKph.toFixed(1)}`
      : nextChange.nextSpeedKph.toFixed(1)
    : null

  return (
    <main className="content rally-screen">
      {status === 'armed' ? (
        <section className="armed-card">
          <div className="eyebrow">ARMED</div>
          <div className="countdown">{waitingSeconds.toFixed(1)}</div>
          <div className="countdown-label">SECONDS TO START</div>
          <div className="clock-line">START {clockTime(startMs)}</div>
          <div className="rally-flags"><span>GPS {gpsEnabled ? 'LIVE' : 'OFF'}</span><span>WAKE {wakeHeld ? 'ON' : wakeSupported ? 'WAIT' : 'N/A'}</span></div>
        </section>
      ) : (
        <>
          <section className={`delta-card ${timingClass}`}>
            <div className="delta-number">{formatDeviation(deltaSeconds)}</div>
            <div className="delta-label">SECONDS {stateLabel}</div>
          </section>

          <section className="rally-data-deck">
            <section className="target-card">
              <div>
                <span>{inZone ? `${currentSegment?.zoneType ?? 'ZONE ?'} ${currentZoneBasis === 'time' ? 'TIME' : 'SPEED'}` : 'TARGET'}</span>
                {inZone && currentZoneBasis === 'time' ? (
                  <strong className="time-target">{formatDuration(currentSegment?.zoneDurationSeconds ?? 0)}</strong>
                ) : (
                  <><strong>{targetSpeed.toFixed(1)}</strong><small>km/h</small></>
                )}
              </div>
              <div><span>GPS SPEED</span><strong>{gpsSpeedKph === null ? '—' : gpsSpeedKph.toFixed(1)}</strong><small>km/h</small></div>
            </section>

            <section className="trip-card">
              <span>ODO</span>
              <strong>{rallyDistanceKm.toFixed(3)}</strong>
              <small>km</small>
            </section>

            <section className="next-card">
              <span>NEXT</span>
              {nextChange ? (
                <div className="next-main"><strong>{nextChange.distanceKm.toFixed(3)}</strong><small>km</small><b>→ {nextLabel}</b></div>
              ) : (
                <div className="next-main"><strong>END</strong><b>{remainingKm.toFixed(3)} km</b></div>
              )}
            </section>
          </section>

          {activeSftcLog && (
            <section className="panel" style={{ textAlign: 'center' }}>
              <div className="eyebrow">SFTC {String(activeSftcLog.number).padStart(2, '0')} RECORDED</div>
              <h2 style={{ marginBottom: '8px' }}>WRITE</h2>
              <div style={{ fontSize: '3.2rem', lineHeight: 1, fontWeight: 900, letterSpacing: '0.02em', margin: '10px 0 18px' }}>
                {clockTime(activeSftcLog.cardTimeMs)}
              </div>
              <div className="session-times" style={{ justifyContent: 'center', gap: '16px', flexWrap: 'wrap' }}>
                <span>ODO {activeSftcLog.odoKm.toFixed(3)} km</span>
                <span>ACTUAL {clockTime(activeSftcLog.hitMs)}</span>
                <span>{formatDeviation(activeSftcLog.deviationSeconds)} {timingState(activeSftcLog.deviationSeconds)}</span>
              </div>
              <button className="primary-button full-button" style={{ marginTop: '16px' }} onClick={dismissSftc}>OK</button>
            </section>
          )}

          {activeTcLog && (
            <section className="panel">
              <div className="eyebrow">TC {String(activeTcLog.number).padStart(2, '0')} RECORDED</div>
              <h2>NEW START TIME?</h2>
              <p className="section-copy">Normal scratch is active. Use this only if the marshal gives you an official new start time.</p>
              <label>OFFICIAL RESTART TIME
                <input type="time" step="1" value={restartTime} onChange={(e) => setRestartTime(e.target.value)} />
              </label>
              <div className="launch-row">
                <button className="primary-button" onClick={() => applyOfficialRestart(activeTcLog.id, restartTime)}>APPLY NEW START</button>
                <button className="secondary-button" onClick={dismissRestartOption}>DISMISS</button>
              </div>
            </section>
          )}

          <section className="timing-strip">
            <div><span>ACTUAL</span><strong>{clockTime(nowMs)}</strong></div>
            <div><span>IDEAL</span><strong>{startMs === null ? '—' : clockTime(startMs + idealElapsedSeconds * 1000)}</strong></div>
          </section>

          <section className="rally-control-dock">
            <div className="tc-actions">
              <button className="tc-button" onClick={markTc}>TC</button>
              <button className="tc-button sftc-button" onClick={markSftc} disabled={Boolean(activeSftcLog)}>SFTC</button>
            </div>
            <section className="odo-controls">
              <button onClick={() => changeOdo(-0.01)}>−10 m</button>
              <button className="set-odo" onClick={setOdo}>SET ODO</button>
              <button onClick={() => changeOdo(0.01)}>+10 m</button>
            </section>
          </section>
        </>
      )}

      {gpsError && <div className="error-box">GPS: {gpsError}</div>}
      <div className="rally-actions">
        {status === 'running' && <button className="stop-button" onClick={endSession}>END SESSION</button>}
        <button className="ghost-button" onClick={resetRun}>RESET RUN</button>
      </div>
    </main>
  )
}

type ControlsScreenProps = {
  readOnly: boolean
  tcLogs: TcLog[]
  sftcLogs: SftcLog[]
  estimateTcOdo: (tcId: string, officialClockValue: string) => { odoKm: number } | null
  updateTcCorrection: (
    tcId: string,
    officialClockValue: string,
    correctedOdoKm: number,
    odoSource: 'gps-auto' | 'manual'
  ) => void
}

function ControlsScreen({ readOnly, tcLogs, sftcLogs, estimateTcOdo, updateTcCorrection }: ControlsScreenProps) {
  const latestTcId = tcLogs.length ? tcLogs[tcLogs.length - 1].id : null

  return (
    <main className="content controls-screen">
      <section className="panel">
        <div className="eyebrow">CONTROL RECORD</div>
        <h1>TIME CONTROLS</h1>
        <p className="section-copy controls-intro">{readOnly ? 'Completed controls are read-only. Export a backup to keep the full record.' : 'Enter marshal time as HHMMSS or HH:MM:SS. Manual ODO correction on the latest TC also aligns the live odometer; automatic time correction preserves live distance.'}</p>

        {tcLogs.length === 0 ? (
          <p className="empty-log">No TCs recorded yet.</p>
        ) : (
          [...tcLogs].reverse().map((log) => (
            <TcCorrectionCard
              key={log.id}
              log={log}
              isLatest={log.id === latestTcId}
              readOnly={readOnly}
              estimateTcOdo={estimateTcOdo}
              onApply={updateTcCorrection}
            />
          ))
        )}
      </section>

      {sftcLogs.length > 0 && (
        <section className="panel tc-log-panel">
          <h2>SFTC RECORD</h2>
          {sftcLogs.map((log) => (
            <div className="tc-log-row" key={log.id}>
              <div className="tc-log-number">SFTC {String(log.number).padStart(2, '0')}</div>
              <div><span>ODO</span><strong>{log.odoKm.toFixed(3)} km</strong></div>
              <div><span>WRITE</span><strong>{clockTime(log.cardTimeMs)}</strong></div>
              <div><span>ACTUAL</span><strong>{clockTime(log.hitMs)}</strong></div>
            </div>
          ))}
        </section>
      )}
    </main>
  )
}

type TcCorrectionCardProps = {
  readOnly: boolean
  log: TcLog
  isLatest: boolean
  estimateTcOdo: (tcId: string, officialClockValue: string) => { odoKm: number } | null
  onApply: (
    tcId: string,
    officialClockValue: string,
    correctedOdoKm: number,
    odoSource: 'gps-auto' | 'manual'
  ) => void
}

function TcCorrectionCard({ readOnly, log, isLatest, estimateTcOdo, onApply }: TcCorrectionCardProps) {
  const [time, setTime] = useState(timeInputValue(effectiveTcHitMs(log)))
  const [odo, setOdo] = useState((log.officialOdoKm ?? log.odoKm).toFixed(3))
  const [odoSource, setOdoSource] = useState<'gps-auto' | 'manual'>(
    log.odoCorrectionSource === 'manual' ? 'manual' : 'gps-auto'
  )
  const [autoOdoAvailable, setAutoOdoAvailable] = useState(false)
  const hasOfficialCorrection = log.officialHitMs !== null && log.officialHitMs !== undefined &&
    log.officialOdoKm !== null && log.officialOdoKm !== undefined
  const effectiveDeviation = effectiveTcDeviationSeconds(log)

  useEffect(() => {
    setTime(timeInputValue(effectiveTcHitMs(log)))
    setOdo((log.officialOdoKm ?? log.odoKm).toFixed(3))
    setOdoSource(log.odoCorrectionSource === 'manual' ? 'manual' : 'gps-auto')
    setAutoOdoAvailable(Boolean(estimateTcOdo(log.id, timeInputValue(effectiveTcHitMs(log)))))
  }, [log.hitMs, log.odoKm, log.officialHitMs, log.officialOdoKm, log.odoCorrectionSource])

  const updateTimeAndAutoOdo = (nextTime: string) => {
    setTime(nextTime)
    const suggestion = estimateTcOdo(log.id, nextTime)
    if (suggestion) {
      setOdo(suggestion.odoKm.toFixed(3))
      setOdoSource('gps-auto')
      setAutoOdoAvailable(true)
    } else {
      setAutoOdoAvailable(false)
    }
  }

  return (
    <div className="tc-correction-card">
      <div className="tc-correction-head">
        <strong>TC {String(log.number).padStart(2, '0')}</strong>
        <span>{readOnly ? 'COMPLETED' : isLatest ? 'LIVE ANCHOR' : 'HISTORY'}</span>
      </div>

      <div className="tc-correction-meta">
        <span>CAPTURED {clockTime(log.hitMs)} · {log.odoKm.toFixed(3)} km</span>
      </div>

      <div className="tc-correction-fields">
        <label>TC TIME
          <input
            disabled={readOnly}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            placeholder="HH:MM:SS"
            value={time}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => updateTimeAndAutoOdo(e.target.value)}
            onBlur={() => {
              const parsed = editableClockMs(time, log.hitMs)
              if (parsed !== null) setTime(timeInputValue(parsed))
            }}
          />
        </label>
        <label>TC ODO km
          <input
            disabled={readOnly}
            inputMode="decimal"
            type="number"
            step="0.001"
            value={odo}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setOdo(e.target.value)
              setOdoSource('manual')
            }}
          />
        </label>
      </div>

      <div className="tc-correction-meta">
        <span>{odoSource === 'gps-auto' ? 'ODO AUTO-CALIBRATED FROM TIME' : 'ODO MANUAL OVERRIDE'}</span>
        {!autoOdoAvailable && <span>GPS auto ODO unavailable for this time · ODO remains editable</span>}
        {hasOfficialCorrection && <span>{formatDeviation(effectiveDeviation)} {timingState(effectiveDeviation)}</span>}
        {hasOfficialCorrection && log.correctionMethod && (
          <span>GPS {log.correctionMethod.toUpperCase()}{log.correctionGpsAccuracyM === null || log.correctionGpsAccuracyM === undefined ? '' : ` · ${Math.round(log.correctionGpsAccuracyM)} m accuracy`}</span>
        )}
        {log.officialRestartMs && <span>Restart {clockTime(log.officialRestartMs)}</span>}
        {!isLatest && <span>History edit only · live timing is anchored by the latest TC</span>}
        <span>Original capture retained</span>
      </div>
      <button className="primary-button full-button" disabled={readOnly} onClick={() => onApply(log.id, time, Number(odo), odoSource)}>
        APPLY TC CORRECTION
      </button>
    </div>
  )
}

export default App

