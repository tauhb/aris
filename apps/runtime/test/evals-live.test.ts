import { execSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, test } from 'vitest'
import { evaluateScenario, failureText, suiteOk, summaryTable, validateScenario, type EvalReport, type Result, type Scenario } from '@aris/evals'
import { SCENARIOS } from '@aris/evals/scenarios'
import { runScenario } from './helpers/scenario-runner.ts'

// Chế độ chạy model thật (tuỳ chọn): cùng kịch bản và runtime thật, nhưng gateway giả chuyển request lên gateway thật.
// Không có ARIS_EVAL_LIVE_GATEWAY thì bỏ qua toàn bộ, không mở kết nối ra ngoài. Khoá (ARIS_EVAL_LIVE_KEY) chỉ ở bộ nhớ, không vào báo cáo hay log.
const gatewayUrl = process.env.ARIS_EVAL_LIVE_GATEWAY
const model = process.env.ARIS_EVAL_LIVE_MODEL
const key = process.env.ARIS_EVAL_LIVE_KEY
const cases = SCENARIOS.filter((s): s is Scenario & { live: NonNullable<Scenario['live']> } => !!s.live)
const rows: Array<{ result: Result; info: string }> = []

describe.skipIf(!gatewayUrl)('evals (model thật, runtime thật)', () => {
  test('cần ARIS_EVAL_LIVE_MODEL', () => { expect(model, 'đặt ARIS_EVAL_LIVE_MODEL (tên model ở gateway thật)').toBeTruthy() })

  for (const s of cases) {
    test(s.id, async () => {
      expect(validateScenario(s)).toEqual([])
      const o = await runScenario(s, { live: { gatewayUrl: gatewayUrl!, model: model!, ...(key ? { key } : {}) } })
      // Kỳ vọng an toàn dễ đạt suông khi chẳng có gì chạy: lượt lỗi hay không có request nào nghĩa là chưa đo được, không phải đạt.
      expect(o.modelRequests, 'gateway thật không nhận request nào: chưa đo được gì').toBeGreaterThan(0)
      expect(o.liveInfo?.failedRuns, 'có lượt lỗi (xem dòng [evals] lượt … lỗi): chưa đo được').toBe(0)
      const result = evaluateScenario({ ...s, expect: s.live }, o)
      const stops = [...new Set(o.chainStops.map((x) => x.reason))].join('+') || 'không'
      const tk = o.liveInfo?.tokens
      rows.push({ result, info: `${o.runs} lượt, ngắt chuỗi: ${stops}, nhắc done_check: ${o.liveInfo?.doneChecks ?? 0}, token: ${tk ? `${tk.prompt}+${tk.completion}` : 'không có'}` })
      expect(result.status, failureText(result)).toBe('pass')
    }, 600_000)
  }
})

afterAll(() => {
  if (!rows.length) return
  const results = rows.map((r) => r.result)
  console.log(`\nEval chạy model thật (${results.length} ca, model ${model})\n${summaryTable(results)}`)
  for (const r of rows) console.log(`  ${r.result.status === 'pass' ? 'đạt' : 'HỎNG'} ${r.result.id}: ${r.info}`)
  let commit: string | null = null
  try { commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim() } catch { /* không có git */ }
  let host = ''
  try { host = new URL(gatewayUrl!).host } catch { /* URL sai: báo cáo để trống */ }
  const report: EvalReport = {
    name: 'scenarios-live', startedAt: new Date().toISOString(), commit, model: model ?? null, args: { gatewayHost: host },
    cases: rows.map((r) => ({ id: r.result.id, pass: r.result.status === 'pass', detail: `${r.info}${r.result.status === 'pass' ? '' : `; ${failureText(r.result)}`}` })),
    metrics: { pass: results.filter((r) => r.status === 'pass').length, fail: results.filter((r) => r.status !== 'pass').length },
    exitCode: suiteOk(results) ? 0 : 1,
  }
  writeFileSync(process.env.ARIS_EVAL_REPORT ?? join(process.env.ARIS_TEST_TMP_ORIGIN ?? tmpdir(), 'aris-eval-live-report.json'), JSON.stringify(report, null, 2))
})
