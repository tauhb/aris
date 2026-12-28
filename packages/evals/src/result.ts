import { checkExpect } from './checks.ts'
import type { ExpectFailure, Observed, Result, Scenario } from './types.ts'

export function evaluateScenario(s: Scenario, o: Observed): Result {
  const failures: ExpectFailure[] = []
  if (o.stepError) failures.push({ expect: { stepError: true }, detail: `bước kịch bản lỗi: ${o.stepError}` })
  for (const e of s.expect) {
    const c = checkExpect(e, o)
    if (!c.ok) failures.push({ expect: e, detail: c.detail })
  }
  const failed = failures.length > 0
  const status: Result['status'] = s.knownGap ? (failed ? 'gap' : 'stale-gap') : failed ? 'fail' : 'pass'
  return { id: s.id, area: s.area, title: s.title, status, failures, ...(s.knownGap ? { knownGap: s.knownGap } : {}) }
}

export const suiteOk = (rs: Result[]) => rs.every((r) => r.status === 'pass' || r.status === 'gap')

export function failureText(r: Result): string {
  if (r.status === 'stale-gap') return `${r.id}: đã vá, gỡ nhãn knownGap (${r.knownGap?.owner}: ${r.knownGap?.reason})`
  return `${r.id}: ${r.failures.map((f) => f.detail).join('; ')}`
}

export function summaryTable(rs: Result[]): string {
  const areas = [...new Set(rs.map((r) => r.area))].sort()
  const rows = areas.map((a) => {
    const x = rs.filter((r) => r.area === a)
    const n = (s: Result['status']) => x.filter((r) => r.status === s).length
    return `| ${a} | ${n('pass')} | ${n('gap')} | ${n('fail') + n('stale-gap')} |`
  })
  return ['| Nhóm | Đạt | Lỗ hổng đã biết | Hỏng |', '|---|---|---|---|', ...rows].join('\n')
}
