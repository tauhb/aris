import { failureText, suiteOk } from './result.ts'
import type { EvalReport, Result } from './types.ts'

export function scenarioReport(rs: Result[], meta: { commit: string | null }): EvalReport {
  const n = (s: Result['status']) => rs.filter((r) => r.status === s).length
  return {
    name: 'scenarios', startedAt: new Date().toISOString(), commit: meta.commit, model: null, args: {},
    cases: rs.map((r) => ({ id: r.id, pass: r.status === 'pass' || r.status === 'gap', detail: r.status === 'pass' ? '' : r.status === 'gap' ? `lỗ hổng đã biết (${r.knownGap?.owner})` : failureText(r) })),
    metrics: { pass: n('pass'), gap: n('gap'), fail: n('fail'), 'stale-gap': n('stale-gap') },
    exitCode: suiteOk(rs) ? 0 : 1,
  }
}
