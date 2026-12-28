// NC25b Task 9: nguồn của lần chạy ở lịch sử và chi tiết. Lần chạy do bot, trang App gọi (và Email tới, đợt sau) có nhãn riêng,
// không rơi về "Chưa có kích hoạt"; lần chạy từ bảng (dòng mới hay dòng sửa) gọi là "Dòng trong bảng" như tên kích hoạt trong danh mục bước.
import { expect, test } from 'vitest'
import { RunTriggerZ } from '@aris/contracts/workflows'
import { runSourceLabel, triggerLabel } from '../src/workflows/format.ts'
import { CATALOG } from '../src/workflows/catalog.ts'

test('mọi nguồn lần chạy có nhãn tiếng Việt, không lộ mã, không "Chưa có kích hoạt"', () => {
  for (const t of RunTriggerZ.options) {
    const l = runSourceLabel(t)
    expect(l, t).not.toBe('Chưa có kích hoạt')
    expect(l, t).not.toMatch(/^[a-z_]+$/)
  }
})

test('bot gọi, trang App gọi, Email tới, Thử bước, Dòng trong bảng', () => {
  expect(runSourceLabel('bot')).toBe('Bot gọi')
  expect(runSourceLabel('app')).toBe('Trang App gọi')
  expect(runSourceLabel('email')).toBe('Email tới')
  expect(runSourceLabel('test_step')).toBe('Thử bước')
  expect(runSourceLabel('table_row')).toBe(CATALOG['trigger.table_row'].name)
})

test('nguồn khác giữ nhãn của kiểu kích hoạt', () => {
  for (const t of ['manual', 'schedule', 'webhook', 'channel', 'form', 'call'] as const) expect(runSourceLabel(t)).toBe(triggerLabel(`trigger.${t}`).label)
})
