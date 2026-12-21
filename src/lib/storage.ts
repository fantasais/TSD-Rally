import type { RallySession, RallySettings } from '../types'
import { isSession, isSettings, validateStoredValue } from './validation.ts'

export const SESSION_KEY = 'tsd:session:v03'
export const SETTINGS_KEY = 'tsd:settings:v03'
export const GPS_KEY = 'tsd:gps:v01'
export const HISTORY_KEY = 'tsd:gps-history:v01'
export const ARCHIVE_KEY = 'tsd:archives:v01'
let issue: string | null = null
let writeIssue = false
const failedWrites = new Set<string>()
const listeners = new Set<() => void>()
export const getStorageIssue = () => issue
export function subscribeStorageIssue(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
function report(message: string | null, isWrite = false) {
  issue = message; writeIssue = isWrite
  for (const listener of listeners) listener()
}

export function loadJson<T>(key: string, fallback: T): T {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(key)
    if (!raw) return fallback
    const value: unknown = JSON.parse(raw)
    if (!validateStoredValue(key, value)) throw new Error('Invalid saved data')
    return value as T
  } catch {
    if (raw) {
      try { localStorage.setItem(`${key}:recovery`, raw) } catch { /* Keep the original key intact until a replacement can be saved. */ }
      report('Saved data could not be restored. A recovery copy was kept where storage allows. Export a backup before resetting.')
    } else report('Device storage is unavailable. Keep this app open and export your run before closing it.', true)
    return fallback
  }
}

export function saveJson<T>(key: string, value: T): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    failedWrites.delete(key)
    if (writeIssue && failedWrites.size === 0) report(null)
    return true
  } catch {
    failedWrites.add(key)
    report('Changes are only in memory: device storage is full or unavailable. Export your run before closing this app.', true)
    return false
  }
}

export function archiveSession(session: RallySession): boolean {
  if (session.status === 'idle') return true
  const archives = loadJson<RallySession[]>(ARCHIVE_KEY, [])
  const id = session.id ?? `${session.startMs}`
  return saveJson(ARCHIVE_KEY, [...archives.filter(s => (s.id ?? `${s.startMs}`) !== id), session])
}

export type RallyBackup = { version: 1; settings: RallySettings; session: RallySession; archives: RallySession[] }
export function parseBackup(text: string): RallyBackup {
  const data = JSON.parse(text)
  if (data?.version !== 1 || !isSettings(data.settings) || !isSession(data.session) || !Array.isArray(data.archives) || !data.archives.every(isSession)) {
    throw new Error('This file is not a valid TSD Rally backup.')
  }
  return data
}

export function downloadText(name: string, text: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a'); a.href = url; a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
