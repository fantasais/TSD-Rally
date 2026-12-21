import assert from 'node:assert/strict'
import { finishSession, restoreSession, resultNotice, sessionResult, startSession, tcOdoAdjustment } from '../src/lib/session.ts'
import type { RallySession, RallySettings } from '../src/types.ts'

const idle: RallySession = { status: 'idle', startMs: null, stopMs: null, rawBaselineKm: 0, manualOffsetKm: 0,
  timingAnchorDistanceKm: 0, timingAnchorIdealElapsedSeconds: 0, tcCount: 0, tcLogs: [], sftcLogs: [] }
const settings: RallySettings = { startDateTime: '2026-12-18T10:00:00', calibrationFactor: 1, scratchSeconds: 60,
  sectors: [{ id: 's', fromKm: 0, toKm: 100, speedKph: 60 }] }
const event = { id: 'e', atMs: 1000, type: 'session-started' as const, message: 'Start' }
const run = startSession(idle, 'running', 1000, 100, settings, event)
assert.throws(() => startSession(run, 'running', 2000, 100, settings, event), /archive/)
const armed = startSession(idle, 'armed', 1000, 100, settings, event)
assert.throws(() => startSession(armed, 'armed', 2000, 100, settings, event), /archive/)
const at10 = sessionResult(run, 110, settings, 601000)
assert.equal(at10.distanceKm, 10)
assert.equal(at10.deltaSeconds, 0)
settings.sectors[0].speedKph = 30; settings.calibrationFactor = 2
assert.deepEqual(sessionResult(run, 110, settings, 601000), at10)
const stopped = finishSession(run, 110, settings, 601000)
assert.deepEqual(sessionResult(stopped, 111, settings, 9999999), at10)
assert.throws(() => startSession(stopped, 'running', 2000, 100, settings, event), /archive/)
assert.deepEqual(finishSession(stopped, 500, settings, 999999), stopped)
const legacy = { ...stopped }; delete legacy.finalResult; delete legacy.settingsSnapshot
const restored = restoreSession(legacy, settings, 110)
assert.ok(restored.finalResult)
assert.deepEqual(sessionResult(restored, 999, settings, 9999999), restored.finalResult)
const tc = { odoKm: 10.1, liveOdoAdjustmentKm: 0 } as any
const firstCorrection = tcOdoAdjustment(tc, 10, 10.1, 'manual')
assert.ok(Math.abs(firstCorrection.offsetDelta + 0.1) < 1e-9)
assert.equal(tcOdoAdjustment({ ...tc, liveOdoAdjustmentKm: firstCorrection.adjustment }, 10, 10.1, 'manual').offsetDelta, 0)
assert.ok(Math.abs(tcOdoAdjustment({ ...tc, liveOdoAdjustmentKm: firstCorrection.adjustment }, 10, 10, 'gps-auto').offsetDelta - 0.1) < 1e-9)
console.log('Run protection, pinned settings and immutable final results: PASS')

const historical = { ...legacy, finalResultSource: undefined, stopMs: 601000,
  eventLogs: [{ id: 'end', atMs: 601000, type: 'session-ended' as const, message: 'End', odoKm: 12 }] }
const fromEvent = restoreSession(historical, settings, 1000)
assert.equal(fromEvent.finalResult?.distanceKm, 12)
assert.equal(fromEvent.finalResultSource, 'end-event')
assert.equal(fromEvent.resultSettingsInferred, true)
assert.match(resultNotice(fromEvent)!, /inferred settings/)
const estimate = restoreSession({ ...historical, eventLogs: [] }, settings, 1000)
assert.equal(estimate.finalResultSource, 'legacy-estimate')
assert.match(resultNotice(estimate)!, /later GPS travel/)
const frozen = restoreSession({ ...historical, finalResult: at10 }, settings, 1000)
assert.deepEqual(frozen.finalResult, at10)
assert.equal(frozen.finalResultSource, 'legacy-unverified')
assert.deepEqual(restoreSession(stopped, settings, 1000), stopped)
assert.equal(resultNotice(stopped), null)
