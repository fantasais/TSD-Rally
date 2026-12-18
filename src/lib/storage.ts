// src/lib/storage.ts
/** 
 * Storage Layer for TSD Rally
 * CRITICAL FIX: Separates Session State from Setup Data
 * - SESSION_KEY: Active session state (history, logs, odo)
 * - SETUP_KEY: Speed chart/setup data (safe to edit)
 */

export const SESSION_KEY = 'tsd:session:v02' 
export const SETUP_KEY = 'tsd:setup:v01'       
export const TC_LOGS_KEY = 'tsd:tc-logs:v01'    
export const HISTORY_WINDOW_MS = 15 * 60 * 1000

// Critical for preventing "Setup erasing active run"
export async function getSessionId(): Promise<string | null> {
  try {
    const idKey = 'tsd:sessionId:v01'
    const rawId = localStorage.getItem(idKey)
    return rawId ? JSON.parse(rawId) : null
  } catch {
    return null
  }
}

export async function setSessionId(id: string): Promise<void> {
  localStorage.setItem('tsd:sessionId:v01', JSON.stringify(id))
}

/**
 * Saves entire session object (history, logs, odo state).
 * Does NOT touch Setup or Chart data.
 */
export async function saveSession(sessionData: any): Promise<void> {
  try {
    const sessionId = await getSessionId()
    if (!sessionId) return
    
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      ...sessionData,
      sessionId: sessionId,
      updatedAt: Date.now()
    }))
  } catch (error) {
    console.error('TSD Storage Error:', error)
  }
}

/**
 * Loads active session object from storage.
 */
export async function loadSession(): Promise<any | null> {
  try {
    const sessionId = await getSessionId()
    if (!sessionId) return null
    
    const data = localStorage.getItem(SESSION_KEY)
    return data ? JSON.parse(data) : null
  } catch (error) {
    console.error('TSD Session Load Error:', error)
    return null
  }
}

// Helper for raw GPS history
export const HISTORY_KEY = 'tsd:gps-history:v01' 

/**
 * Loads raw GPS history safely
 */
export function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

/**
 * Saves raw GPS history safely
 */
export function saveJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Silent failure on localStorage errors
  }
}

// Event Log Helper
export type RallyEventLog = {
  id: string
  atMs: number
  type: 'session-armed' | 'session-started' | 'session-ended' | 
         'odo-adjusted' | 'tc-captured' | 'sftc-captured' | 'gps-stationary-on' | 'gps-stationary-off'
  message: string
  odoKm?: number | null
}

const MAX_EVENT_LOGS = 500

export function appendRallyEvent(events: RallyEventLog[] | undefined, event: RallyEventLog): RallyEventLog[] {
  const next = [...(events ?? []), event]
  return next.length > MAX_EVENT_LOGS ? next.slice(next.length - MAX_EVENT_LOGS) : next
}
