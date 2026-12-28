import { expect, test } from 'vitest'
import { SCENARIOS } from '../scenarios/index.ts'
import { validateScenario } from '../src/validate.ts'

test('id kịch bản duy nhất và mọi kịch bản hợp lệ', () => {
  const ids = SCENARIOS.map((s) => s.id)
  expect(new Set(ids).size).toBe(ids.length)
  for (const s of SCENARIOS) expect(validateScenario(s), s.id).toEqual([])
})
