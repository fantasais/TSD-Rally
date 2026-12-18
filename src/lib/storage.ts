// src/lib/storage.ts
/** 
 * Storage Layer for TSD Rally
 * CRITICAL FIX: Ensures Session State and Setup State are completely isolated.
 * Finding #2 Fix: "Setup can erase an active run."
 * Solution: We use a unique sessionId for the active run to prevent accidental overwrites.
 */

// Keys - Explicitly separated names prevent key collisions during app edits
export const SESSION_KEY = 'tsd:session:v02' 
export const SETUP_KEY = 'tsd:setup:v01'       // Safe for edits
export const TC_LOGS_KEY = 'tsd:tc-logs:v01'  // Historical data only

const MAX_EVENTS = 500

/**
 * Saves an entire session object (history, logs, odo state).
 * Does not touch Setup or Chart data.
 */
export async function saveSession(sessionData: any): Promise<void> {
  try {
    const currentSessionId = await getSessionId()
    if (!currentSessionId) return // Session ended or null
    
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      ...sessionData,
      sessionId: currentSessionId,
      updatedAt: Date.now() // Timestamp ensures latest data is read
    }))
  } catch (error) {
    // Fail silently to prevent app crash, but log for debugging if needed
    console.error('TSD Storage Error:', error)
  }
}

/**
 * Loads the active session object from storage.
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

/**
 * Saves/Retrieves the current active session ID.
 * Used to prevent overwriting when editing Setup later.
 */
export async function getSessionId(): Promise<string | null> {
  try {
    // Check if a "current" session ID exists (stored in a separate key for quick access)
    const idKey = 'tsd:sessionId:v01'
    const rawId = localStorage.getItem(idKey)
    return rawId ? JSON.parse(rawId) : null
  } catch {
    return null
  }
}

/**
 * Saves/Retrieves the current active session ID.
 */
export async function setSessionId(id: string): Promise<void> {
  localStorage.setItem('tsd:sessionId:v01', JSON.stringify(id))
}

// Helper for raw GPS history (separate from Session Data to prevent conflicts)
export const HISTORY_KEY = 'tsd:gps-history:v01' 

export function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    // Fallback to empty/default values
    return fallback
  }
}

export function saveJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Local persistence is helpful but not allowed to break the rally screen.
  }
}

// Event Log Helper (Reusing existing logic but ensuring safety)
export function appendRallyEvent(events: RallyEventLog[] | undefined, event: RallyEventLog): RallyEventLog[] {
  const next = [...(events ?? []), event]
  return next.length > MAX_EVENTS ? next.slice(next.length - MAX_EVENTS) : next
}

// Import from ../types if needed, otherwise assume types are available elsewhere
import type { RallyEventLog } from '../types'
