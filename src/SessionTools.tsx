import { useEffect, useMemo, useRef, useState } from 'react'
import type { RallyResult, RallySession, RallySettings } from './types'
import { resultNotice } from './lib/session'
import { ARCHIVE_KEY, downloadText, getStorageIssue, loadJson, parseBackup, subscribeStorageIssue } from './lib/storage'

export function StorageStatus() {
  const [issue, setIssue] = useState(getStorageIssue)
  useEffect(() => subscribeStorageIssue(() => setIssue(getStorageIssue())), [])
  return issue ? <div className="error-box" role="alert">{issue}</div> : null
}

export default function SessionTools({ session, result, settings, onRestore }: {
  session: RallySession; result: RallyResult; settings: RallySettings; onRestore: (settings: RallySettings, session: RallySession, archives: RallySession[]) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const active = session.status === 'armed' || session.status === 'running'
  const archivedRuns = useMemo(() => loadJson<RallySession[]>(ARCHIVE_KEY, []), [session])
  const exportBackup = () => downloadText(`tsd-rally-${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify({ version: 1, settings, session: session.status === 'idle' ? session : { ...session, status: 'stopped',
      stopMs: session.stopMs ?? Date.now(), settingsSnapshot: session.settingsSnapshot ?? settings, finalResult: result, finalResultSource: session.finalResultSource ?? (session.status === 'stopped' ? 'legacy-unverified' : 'captured'),
      pendingRestartTcId: null, pendingSftcId: null }, archives: loadJson<RallySession[]>(ARCHIVE_KEY, []) }, null, 2))
  const exportCsv = () => {
    const quote = (s: unknown) => `"${String(s ?? '').replaceAll('"', '""')}"`
    const sessions = [...new Map([...loadJson<RallySession[]>(ARCHIVE_KEY, []), session].map(run => [run.id ?? run.startMs, run])).values()]
    const rows: unknown[][] = [['session', 'control', 'captured_time', 'captured_odo_km', 'captured_deviation_s', 'official_time', 'official_odo_km', 'official_deviation_s']]
    for (const run of sessions) for (const [kind, logs] of [['TC', run.tcLogs ?? []], ['SFTC', run.sftcLogs ?? []]] as const) {
      for (const log of logs) {
        const tc = 'scratchSeconds' in log ? log : null
        rows.push([run.id ?? run.startMs, `${kind} ${log.number}`, new Date(log.hitMs).toISOString(), log.odoKm, log.deviationSeconds,
          tc?.officialHitMs ? new Date(tc.officialHitMs).toISOString() : '', tc?.officialOdoKm, tc?.officialDeviationSeconds])
      }
    }
    downloadText('tsd-rally-controls.csv', rows.map(row => row.map(quote).join(',')).join('\r\n'), 'text/csv')
  }
  return <section className="panel session-tools">
    <h2>RUN BACKUPS</h2>
    <p className="section-copy">Resetting a run saves it in this device’s archive. Export a backup to keep a copy outside this browser.</p>
    <div className="launch-row"><button className="secondary-button" onClick={exportBackup}>EXPORT BACKUP</button><button className="secondary-button" onClick={exportCsv}>EXPORT CSV</button></div>
    <button className="small-button" disabled={active} onClick={() => input.current?.click()}>RESTORE BACKUP</button>
    {active && <p className="section-copy">End this run before restoring a backup.</p>}
    <input ref={input} type="file" accept="application/json,.json" hidden onChange={async e => {
      const file = e.target.files?.[0]; e.target.value = ''
      if (!file || active) return
      try {
        const backup = parseBackup(await file.text())
        if (confirm('Restore this backup? Your current run will be archived first. Restored runs open as completed records.')) onRestore(backup.settings, backup.session, backup.archives)
      } catch (error) { alert(error instanceof Error ? error.message : 'Could not restore backup.') }
    }} />
    <details><summary>SAVED RUNS</summary>{archivedRuns.slice().reverse().map(run =>
      <div className="tc-log-row" key={run.id ?? run.startMs}>
        <span>{run.startMs === null ? 'Unstarted' : new Date(run.startMs).toLocaleString()}</span>
        <strong>{run.finalResult?.distanceKm.toFixed(3) ?? '—'} km</strong>{resultNotice(run) && <span className="warning-box">{resultNotice(run)}</span>}<span>{run.tcLogs?.length ?? 0} TC / {run.sftcLogs?.length ?? 0} SFTC</span>
      </div>)}
    </details>
  </section>
}
