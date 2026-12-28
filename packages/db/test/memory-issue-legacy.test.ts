import { expect, test } from 'vitest'
import { issueOf } from '../src/index.ts'

test('dòng bộ nhớ ghi trước khi đổi tên vẫn đọc được loại', () => {
  expect([issueOf({ loai: 'trung' }), issueOf({ loai: 'mau_thuan' }), issueOf({ issue: 'conflict' }), issueOf({})]).toEqual(['duplicate', 'conflict', 'conflict', undefined])
})
