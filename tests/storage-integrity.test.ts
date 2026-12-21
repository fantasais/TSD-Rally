import assert from 'node:assert/strict'
import { ARCHIVE_KEY, archiveSession, getStorageIssue, loadJson, parseBackup, saveJson } from '../src/lib/storage.ts'
import type { RallySession, RallySettings } from '../src/types.ts'
const data = new Map<string, string>()
let fail = false
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => { if (fail) throw new Error('Quota exceeded'); data.set(key, value) }
} })
const settings: RallySettings = { startDateTime: '2026-12-18T10:00:00', calibrationFactor: 1, scratchSeconds: 0,
  sectors: [{ id: 's', fromKm: 0, toKm: 5, speedKph: 30 }] }
const run: RallySession = { id: 'r', status: 'stopped', startMs: 1000, stopMs: 10000, rawBaselineKm: 100, manualOffsetKm: 0,
  timingAnchorDistanceKm: 0, timingAnchorIdealElapsedSeconds: 0, tcCount: 0, tcLogs: [], sftcLogs: [],
  finalResult: { distanceKm: 1, actualElapsedSeconds: 9, idealElapsedSeconds: 120, deltaSeconds: -111 } }
data.set('tsd:settings:v03', JSON.stringify({ ...settings, sectors: {} }))
assert.deepEqual(loadJson('tsd:settings:v03', settings), settings)
assert.ok(data.has('tsd:settings:v03:recovery'))
assert.match(getStorageIssue()!, /could not be restored/)
assert.equal(archiveSession(run), true)
assert.equal(archiveSession(run), true)
assert.equal(loadJson<RallySession[]>(ARCHIVE_KEY, []).length, 1)
fail = true
assert.equal(saveJson('test', { value: 1 }), false)
assert.match(getStorageIssue()!, /only in memory/)
assert.equal(archiveSession({ ...run, id: 'r2' }), false)
fail = false
const backup = { version: 1, settings, session: run, archives: [run] }
assert.deepEqual(parseBackup(JSON.stringify(backup)), backup)
assert.throws(() => parseBackup('{"version":1,"settings":{},"session":{}}'), /valid TSD/)
assert.throws(() => parseBackup(JSON.stringify({ ...backup, archives: [{ status: 'running' }] })), /valid TSD/)
console.log('Saved schema recovery, archive identity, quota visibility and backup validation: PASS')
