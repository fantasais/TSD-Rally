import assert from 'node:assert/strict'
import { estimateRawDistanceAt, gpsQuality, processGpsPoint } from '../src/lib/gps.ts'
import type { GpsPoint, GpsState } from '../src/types.ts'
const empty: GpsState = { enabled: true, rawDistanceKm: 100, lastAcceptedPoint: null, lastObservedPoint: null,
  accuracyM: null, speedKph: null, lastFixMs: null, acceptedFixes: 0, rejectedFixes: 0, isStationary: false,
  stationaryCandidateSinceMs: null, stationaryReleaseFixes: 0, error: null }
const base = 1800000000000
const p = (m: number, seconds: number, speedMps: number | null = 10): GpsPoint => ({ lat: 28 + m / 111320, lon: 77, accuracyM: 4, speedMps, timestampMs: base + seconds * 1000 })
let state = processGpsPoint(empty, p(0, 0))
assert.equal(state.acceptedFixes, 1)
state = processGpsPoint(state, p(1000, 3600))
assert.equal(state.rawDistanceKm, 100)
assert.equal(state.distanceUncertain, true)
state = processGpsPoint(state, p(1010, 3601))
assert.ok(state.rawDistanceKm > 100.009 && state.rawDistanceKm < 100.011)
assert.equal(gpsQuality(state, base + 3601000), 'LIVE')
assert.equal(gpsQuality(state, base + 3607000), 'STALE')
const rejected = processGpsPoint(state, { ...p(2000, 3602), accuracyM: 80 })
assert.equal(rejected.lastFixMs, state.lastFixMs)
assert.equal(rejected.speedKph, state.speedKph)
assert.equal(gpsQuality(rejected, base + 3602000), 'DEGRADED')
const duplicate = processGpsPoint(state, p(1020, 3601))
assert.equal(duplicate.rawDistanceKm, state.rawDistanceKm)
let stopped = processGpsPoint({ ...empty, rawDistanceKm: 0 }, { ...p(0, 0, null), accuracyM: 10 })
for (let i = 1; i <= 100; i++) stopped = processGpsPoint(stopped, { ...p(i % 2 ? 6.7 : 0, i, null), accuracyM: 10 })
assert.equal(stopped.rawDistanceKm, 0)
assert.equal(stopped.isStationary, true)
for (let i = 101; i <= 120; i++) stopped = processGpsPoint(stopped, { ...p((i - 100) * 2, i, null), accuracyM: 10 })
assert.ok(stopped.rawDistanceKm > 0.02, 'slow actual movement eventually releases stationary lock')
const samples = [{ ...p(0, 0), rawDistanceKm: 100, trackingSegment: 0 }, { ...p(10, 1), rawDistanceKm: 100, trackingSegment: 1 }]
assert.equal(estimateRawDistanceAt(samples, base + 500), null)
console.log('GPS initialization, multi-fix gap recovery, stale/rejected status, null-speed drift and slow movement: PASS')
