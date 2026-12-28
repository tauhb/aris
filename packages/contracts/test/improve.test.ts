import { expect, test } from 'vitest'
import { ImproveResult, improveVerdict } from '../src/improve.ts'

test('improveVerdict', () => {
  expect(improveVerdict({ candidatePass: 7, baselinePass: 4, regressed: 0 })).toBe('better')
  expect(improveVerdict({ candidatePass: 6, baselinePass: 4, regressed: 1 })).toBe('tradeoff')
  expect(improveVerdict({ candidatePass: 4, baselinePass: 4, regressed: 0 })).toBe('same')
  expect(improveVerdict({ candidatePass: 3, baselinePass: 4, regressed: 0 })).toBe('worse')
})
test('ImproveResult từ chối target lạ', () => {
  expect(ImproveResult.safeParse({ diagnosis: [], changes: [{ id: 'c1', target: { kind: 'model' }, after: 'x', reason: '', fixes: [] }] }).success).toBe(false)
})
