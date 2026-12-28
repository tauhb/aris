import { expect, test } from 'vitest'
import { FEATURE_GATES, FEATURES, FEATURE_KEYS } from '../src/care.ts'

test('mỗi tính năng khai báo đủ cả bốn cổng (quên nối cổng nào thì test đỏ)', () => {
  for (const k of FEATURE_KEYS) expect([...FEATURES[k].gates].sort(), `tính năng ${k}`).toEqual([...FEATURE_GATES].sort())
})
