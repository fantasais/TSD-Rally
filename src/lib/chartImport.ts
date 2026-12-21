import type { ZoneType } from '../types'

export type LocalOcrMode = 'speed' | 'time' | 'zone_speed' | 'zone_time'
export type ConfidenceLabel = 'high' | 'medium' | 'low'
export type LocalOcrRow = {
  fromKm: number; toKm: number; mode: LocalOcrMode; speedKph: number; durationSeconds: number;
  confidence: ConfidenceLabel; note: string; zoneType?: ZoneType
}

export function zoneMarking(value: string): { isZone: boolean; zoneType?: ZoneType; valueText: string } {
  const labels = value.toUpperCase().match(/\b(?:DZ|FZ)\b/g) ?? []
  const unique = [...new Set(labels)]
  return { isZone: labels.length > 0, zoneType: unique.length === 1 ? unique[0] as ZoneType : undefined,
    valueText: value.replace(/\bDZ\s*\/\s*FZ\b|\b(?:DZ|FZ)\b/gi, '').trim() }
}

export function cleanNumericText(value: string) { return value.toUpperCase().replace(/[OQ]/g, '0').replace(/,/g, '.') }

export function parseDurationText(value: string): number | null {
  const text = zoneMarking(value).valueText.toUpperCase().replace(/,/g, '.').trim().replace(/\bTIME\b/g, '').trim()
  const colon = /^(\d+)\s*:\s*(\d{1,2}(?:\.\d+)?)$/.exec(text)
  if (colon) return Number(colon[2]) < 60 ? Math.round(Number(colon[1]) * 60 + Number(colon[2])) : null
  const units = /^(\d+(?:\.\d+)?)\s*(?:MINUTES?|MINS?|M1N)(?:\s+(\d+(?:\.\d+)?)\s*(?:SECONDS?|SECS?|S))?$/.exec(text)
  if (units) {
    const seconds = Number(units[2] ?? 0)
    return seconds < 60 ? Math.round(Number(units[1]) * 60 + seconds) : null
  }
  const seconds = /^(\d+(?:\.\d+)?)\s*(?:SECONDS?|SECS?|S)$/.exec(text)
  return seconds ? Math.round(Number(seconds[1])) : null
}

export function classifyTimedChartRows(rows: LocalOcrRow[]): LocalOcrRow[] {
  const timeRows = rows.filter(row => row.mode === 'time').length
  const speedRows = rows.filter(row => row.mode === 'speed' || row.mode === 'zone_speed').length
  return rows.map(row => row.mode === 'time' && timeRows < speedRows
    ? { ...row, mode: 'zone_time', note: row.note || 'Fixed-time row in speed chart' } : row)
}

export function dedupeAndAnnotate(rows: LocalOcrRow[]): LocalOcrRow[] {
  const unique: LocalOcrRow[] = []
  for (const row of rows) {
    // Only discard a fully identical row. Conflicting values stay visible so the
    // overlap validator and human review can resolve the source contradiction.
    const sameDistance = (candidate: LocalOcrRow) => Number.isFinite(row.fromKm) && Number.isFinite(row.toKm) &&
      Math.abs(candidate.fromKm - row.fromKm) < 0.001 && Math.abs(candidate.toKm - row.toKm) < 0.001
    const matches = unique.filter(sameDistance)
    const same = matches.find(candidate => candidate.mode === row.mode && candidate.zoneType === row.zoneType && candidate.speedKph === row.speedKph && candidate.durationSeconds === row.durationSeconds)
    if (same) {
      if (row.confidence !== 'high') same.confidence = 'low'
      continue
    }
    const next = { ...row }
    if (matches.length) {
      next.confidence = 'low'; next.note = 'Conflicting rows share these distances. Keep only the row confirmed by the source.'
      for (const match of matches) { match.confidence = 'low'; match.note = next.note }
    }
    unique.push(next)
  }
  unique.forEach((row, index) => {
    if (!Number.isFinite(row.fromKm) || !Number.isFinite(row.toKm) || row.toKm <= row.fromKm) {
      row.confidence = 'low'; row.note ||= 'Check START / END ODO'
    }
    if (index === 0 && Math.abs(row.fromKm) > 0.001) { row.confidence = 'low'; row.note ||= 'First row must start at 0.000 km' }
    if (index > 0 && Math.abs(unique[index - 1].toKm - row.fromKm) > 0.001) {
      row.confidence = 'low'; row.note ||= 'Gap or overlap with previous row'
    }
  })
  return classifyTimedChartRows(unique)
}
