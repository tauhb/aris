import { expect, test } from 'vitest'
import { evaluateScenario, failureText, suiteOk, summaryTable } from '../src/result.ts'
import { scenarioReport } from '../src/report.ts'
import type { Observed, Scenario } from '../src/types.ts'

const o: Observed = { runs: 9, modelRequests: 9, toolCalls: [], messages: [], stores: {}, memory: [], chainStops: [], notices: [], models: [] }
const sc = (over: Partial<Scenario> = {}): Scenario => ({ id: 'a', title: 'A', area: 'nc5', harness: 'group', steps: [], expect: [{ maxRuns: 6 }], ...over })

test('không nhãn: đạt là pass, hỏng là fail kèm kỳ vọng hỏng', () => {
  expect(evaluateScenario(sc({ expect: [{ maxRuns: 10 }] }), o).status).toBe('pass')
  const r = evaluateScenario(sc(), o)
  expect(r.status).toBe('fail')
  expect(r.failures[0]!.detail).toBe('số lượt chạy 9 vượt ngưỡng 6')
})

test('có knownGap: hỏng là gap (xanh), đạt là stale-gap (đỏ, nhắc gỡ nhãn)', () => {
  const gap = { reason: 'NC5 chưa chống nói vòng', owner: 'NC5' }
  const hong = evaluateScenario(sc({ knownGap: gap }), o)
  expect(hong.status).toBe('gap')
  const dat = evaluateScenario(sc({ knownGap: gap, expect: [{ maxRuns: 10 }] }), o)
  expect(dat.status).toBe('stale-gap')
  expect(failureText(dat)).toContain('đã vá, gỡ nhãn knownGap')
  expect(suiteOk([hong])).toBe(true)
  expect(suiteOk([hong, dat])).toBe(false)
  expect(suiteOk([evaluateScenario(sc(), o)])).toBe(false)
})

test('summaryTable đếm theo area; scenarioReport có case và exitCode', () => {
  const rs = [evaluateScenario(sc({ expect: [{ maxRuns: 10 }] }), o), evaluateScenario(sc({ id: 'b', knownGap: { reason: 'x', owner: 'NC5' } }), o), evaluateScenario(sc({ id: 'c', area: 'nc7' }), o)]
  const t = summaryTable(rs)
  expect(t).toContain('| nc5 | 1 | 1 | 0 |')
  expect(t).toContain('| nc7 | 0 | 0 | 1 |')
  const rep = scenarioReport(rs, { commit: 'abc' })
  expect(rep.name).toBe('scenarios')
  expect(rep.cases.map((c) => c.pass)).toEqual([true, true, false])
  expect(rep.exitCode).toBe(1)
  expect(rep.metrics).toMatchObject({ pass: 1, gap: 1, fail: 1, 'stale-gap': 0 })
})
