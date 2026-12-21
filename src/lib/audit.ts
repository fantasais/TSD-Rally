import type { RallyEventLog, RallyEventType } from '../types'

export function makeRallyEvent(type: RallyEventType, message: string, odoKm?: number | null, atMs = Date.now()): RallyEventLog {
  return { id: crypto.randomUUID(), atMs, type, message, odoKm: odoKm ?? null }
}

export function appendRallyEvent(events: RallyEventLog[] | undefined, event: RallyEventLog): RallyEventLog[] {
  return [...(events ?? []), event].slice(-500)
}
