// src/lib/audit.ts
import type { SpeedSector } from '../types'

const MAX_EVENT_LOGS = 500
const EPSILON = 1e-6

export function makeRallyEvent(
  type: any,
  message: string,
  odoKm?: number | null,
  atMs = Date.now()
): RallyEventLog {
  return {
    id: crypto.randomUUID(),
    atMs,
    type,
    message,
    odoKm: odoKm ?? null
  }
}

export function appendRallyEvent(events: RallyEventLog[] | undefined, event: RallyEventLog): RallyEventLog[] {
  const next = [...(events ?? []), event]
  return next.length > MAX_EVENT_LOGS ? next.slice(next.length - MAX_EVENT_LOGS) : next
}

export function sortSectors(sectors: SpeedSector[]): SpeedSector[] {
  return [...sectors].sort((a, b) => a.fromKm - b.fromKm)
}

export function segmentKind(segment: SpeedSector): 'speed' | 'zone' {
  return segment.kind === 'zone' ? 'zone' : 'speed'
}

export function zoneBasis(segment: SpeedSector): 'speed' | 'time' {
  return segment.zoneBasis === 'time' ? 'time' : 'speed'
}

export function sourceBasis(segment: SpeedSector): 'speed' | 'time' {
  return segment.sourceBasis === 'time' ? 'time' : 'speed'
}

function calculateDurationSeconds(segment: SpeedSector): number {
  const distanceKm = Math.max(0, segment.toKm - segment.fromKm)
  if (distanceKm <= EPSILON) return 0

  if (segment.kind === 'zone' && zoneBasis(segment) === 'time') {
    return segment.zoneDurationSeconds || 0
  }

  if (segment.kind === 'speed' && sourceBasis(segment) === 'time') {
    return segment.sourceDurationSeconds || 0
  }

  return segment.speedKph > 0 ? (distanceKm / segment.speedKph) * 3600 : 0
}

function calculateEffectiveSpeed(segment: SpeedSector): number {
  const distanceKm = Math.max(0, segment.toKm - segment.fromKm)
  if (distanceKm <= EPSILON) return 0
  
  if (segment.kind === 'zone' && zoneBasis(segment) === 'time') {
    const duration = segment.zoneDurationSeconds || 0
    return duration > 0 ? (distanceKm / duration) * 3600 : 0
  }

  return segment.speedKph > 0 ? segment.speedKph : 0
}

export function validateSectors(sectors: SpeedSector[]): string[] {
  const errors: string[] = []
  const sorted = sortSectors(sectors)

  if (sorted.length === 0) return ['Add at least one speed-chart entry.']

  sorted.forEach((segment, index) => {
    const kind = segmentKind(segment)
    const label = kind === 'zone' ? `${segment.zoneType ?? 'DZ/FZ'} zone` : 'speed sector'

    if (!Number.isFinite(segment.fromKm) || !Number.isFinite(segment.toKm)) {
      errors.push(`Entry ${index + 1}: distances must be numbers.`)
      return
    }
    if (segment.fromKm < 0) errors.push(`Entry ${index + 1}: start distance cannot be negative.`)
    if (segment.toKm <= segment.fromKm) errors.push(`Entry ${index + 1}: end distance must be greater than start distance.`)

    // CRITICAL FIX #6: Validating OCR speed inputs
    if (kind === 'speed') {
      const sourceBasis = sourceBasis(segment)
      if (!Number.isFinite(segment.speedKph) || segment.speedKph <= 0) {
        errors.push(`Entry ${index + 1} (${label}): invalid or zero speed detected.`)
      }
    } else {
      // Zone type checks
      if (!Number.isFinite(segment.zoneDurationSeconds)) {
        errors.push(`Entry ${index + 1} (${label}): zone time must be greater than zero.`)
      }
    }

    // Check for gaps/overlaps that indicate conflicting data
    if (index > 0) {
      const previous = sorted[index - 1]
      if (Math.abs(previous.toKm - segment.fromKm) > 0.001) {
        errors.push(`Gap/overlap between entries ${index} and ${index + 1}: ${previous.toKm.toFixed(3)} km → ${segment.fromKm.toFixed(3)} km.`)
      }
    }
  })

  if (sorted[0] && Math.abs(sorted[0].fromKm) > EPSILON) {
    errors.push('First speed-chart entry should start at 0.000 km.')
  }

  return errors
}

export function validateSectorWarnings(sectors: SpeedSector[]): string[] {
  const warnings: string[] = []
  const sorted = sortSectors(sectors)

  sorted.forEach((segment, index) => {
    if (!Number.isFinite(segment.fromKm) || !Number.isFinite(segment.toKm)) return
    
    const distanceKm = segment.toKm - segment.fromKm
    const durationSeconds = calculateDurationSeconds(segment)
    
    // Add Warning if Speed is suspiciously low (0-5km/h) or high (>160km/h)
    const effectiveKph = calculateEffectiveSpeed(segment)
    if (Number.isFinite(effectiveKph) && effectiveKph > 160) {
      warnings.push(`Entry ${index + 1}: derived target ${effectiveKph.toFixed(1)} km/h is unusually high.`)
    }
  })
  return warnings
}

export function totalRouteKm(sectors: SpeedSector[]): number {
  const sorted = sortSectors(sectors)
  return sorted.length ? sorted[sorted.length - 1].toKm : 0
}

export function idealElapsedSecondsAtDistance(distanceKm: number, sectors: SpeedSector[]): number {
  const sorted = sortSectors(sectors)
  const distance = Math.max(0, distanceKm)
  let seconds = 0
  
  for (const segment of sorted) {
    if (distance <= segment.fromKm + EPSILON) break
    
    const segmentEnd = Math.min(distance, segment.toKm)
    const coveredKm = Math.max(0, segmentEnd - segment.fromKm)
    const fullKm = Math.max(EPSILON, segment.toKm - segment.fromKm)
    
    const fullDuration = calculateDurationSeconds(segment)
    if (fullDuration > 0) {
      seconds += fullDuration * (coveredKm / fullKm)
    }

    if (distance <= segment.toKm + EPSILON) break
  }
  
  return seconds
}

export function idealTravelSecondsBetween(fromKm: number, toKm: number, sectors: SpeedSector[]): number {
  return idealElapsedSecondsAtDistance(toKm, sectors) - idealElapsedSecondsAtDistance(fromKm, sectors)
}

export function sectorIndexAtDistance(distanceKm: number, sectors: SpeedSector[]): number {
  const sorted = sortSectors(sectors)
  if (!sorted.length) return -1
  const distance = Math.max(0, distanceKm)
  
  const index = sorted.findIndex((segment, i) => {
    const isLast = i === sorted.length - 1
    return distance >= segment.fromKm - EPSILON && (distance < segment.toKm - EPSILON || (isLast && distance <= segment.toKm + EPSILON))
  })

  if (index >= 0) return index
  if (distance > sorted[sorted.length - 1].toKm) return sorted.length - 1
  return 0
}

export function segmentAtDistance(distanceKm: number, sectors: SpeedSector[]): SpeedSector | null {
  const sorted = sortSectors(sectors)
  const index = sectorIndexAtDistance(distanceKm, sorted)
  return index >= 0 ? sorted[index] : null
}

export function targetSpeedAtDistance(distanceKm: number, sectors: SpeedSector[]): number {
  const segment = segmentAtDistance(distanceKm, sectors)
  if (segment && Number.isFinite(segment.speedKph)) return segment.speedKph
  
  return 0
}

export type NextChartChange = {
  distanceKm: number
  nextSpeedKph: number
  nextKind: 'speed' | 'zone'
  nextZoneType: 'DZ' | 'FZ' | null
  nextZoneBasis: 'speed' | 'time' | null
  nextZoneDurationSeconds: number | null
}

export function nextSpeedChange(distanceKm: number, sectors: SpeedSector[]): NextChartChange | null {
  const sorted = sortSectors(sectors)
  const index = sectorIndexAtDistance(distanceKm, sorted)
  if (index < 0 || index >= sorted.length - 1) return null
  const next = sorted[index + 1]
  const kind = segmentKind(next)
  return {
    distanceKm: Math.max(0, sorted[index].toKm - distanceKm),
    nextSpeedKph: calculateEffectiveSpeed(next),
    nextKind: kind,
    nextZoneType: kind === 'zone' ? (next.zoneType ?? 'FZ') : null,
    nextZoneBasis: kind === 'zone' ? zoneBasis(next) : null,
    nextZoneDurationSeconds: kind === 'zone' && zoneBasis(next) === 'time' ? Math.max(0, next.zoneDurationSeconds || 0) : null
  }
}

export function deviationSeconds(actualElapsedSeconds: number, idealElapsedSeconds: number): number {
  return actualElapsedSeconds - idealElapsedSeconds
}

export function formatElapsed(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds)
  const hours = Math.floor(safe / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  const seconds = Math.floor(safe % 60)
  const tenths = Math.floor((safe - Math.floor(safe)) * 10)
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`
}

export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds))
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function formatDeviation(seconds: number): string {
  const sign = seconds > 0 ? '+' : seconds < 0 ? '-' : '±'
  return `${sign}${Math.abs(seconds).toFixed(1)}`
}

import type { RallyEventLog } from '../types'
