// The phone's reports (src/reports/filedReports.ts) for every screen: the report sheet sends through it, Settings ›
// Your reports lists and revokes. The app's sends to the Plus URL sign-in uses; the demo build and tests pass their own.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { Capacitor } from '@capacitor/core'
import { Reports, type FiledReport } from '../../reports/filedReports'
import { nativeReportsHttp, type ReportsHttp } from '../../reports/reportsApi'
import { plusUrl } from '../../plus/plusAddress'
import { filedReportStorage, reportAttemptStorage, reportTokenStorage } from '../../storage'

/** This phone's reports, over `http` (the native client unless a fake is given). */
export function createAppReports(http: ReportsHttp = nativeReportsHttp): Reports {
  return new Reports({
    http,
    plusUrl,
    list: filedReportStorage,
    tokens: reportTokenStorage,
    attempts: reportAttemptStorage,
    appVersion: __APP_VERSION__,
    platform: Capacitor.getPlatform(),
  })
}

let shared: Reports | undefined
const ReportsContext = createContext<Reports | undefined>(undefined)

export function ReportsProvider({ reports, children }: { reports?: Reports; children: ReactNode }) {
  return <ReportsContext.Provider value={reports}>{children}</ReportsContext.Provider>
}

/** The reports given to the app, else the app's own. */
export function useReports(): Reports {
  const given = useContext(ReportsContext)
  if (given) return given
  shared ??= createAppReports()
  return shared
}

/** The reports filed from here, newest first; null while they are read. */
export function useFiledReports(): FiledReport[] | null {
  const reports = useReports()
  const [list, setList] = useState<FiledReport[] | null>(null)
  useEffect(() => {
    let live = true
    const read = () => { reports.list().then((next) => { if (live) setList(next) }, () => { if (live) setList((previous) => previous ?? []) }) }
    read()
    const stop = reports.subscribe(read)
    return () => { live = false; stop() }
  }, [reports])
  return list
}
