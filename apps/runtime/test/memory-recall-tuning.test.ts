import { describe, expect, it } from 'vitest'
import { compareRecall, loadRecallSet } from './helpers/memory-recall.ts'

describe('tập chỉnh: recall_memory trước và sau', () => {
  it('sau không kém trước', () => {
    const { before, after } = compareRecall(loadRecallSet('tuning'))
    expect(after.answered.hit).toBeGreaterThanOrEqual(before.answered.hit)
    expect(after.answered.top8).toBeGreaterThanOrEqual(before.answered.top8)
    expect(after.unrelated.empty).toBeGreaterThanOrEqual(before.unrelated.empty)
  })
})
