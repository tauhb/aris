import { expect, test } from 'vitest'
// @ts-expect-error bridge là JS thuần
import { summarizedSince, tailTranscript, warmThreshold } from '../bridge/warm-summary.js'

test('ngưỡng tóm tắt sẵn = 70% ngưỡng nén', () => {
  expect(warmThreshold(131072)).toBe(Math.floor(0.7 * Math.min(0.7 * 131072, 131072 - 8192)))
  expect(warmThreshold(16000)).toBe(Math.floor(0.7 * (16000 - 8192)))
})

test('đuôi: tối đa 10 tin mới nhất, tối đa 32.000 ký tự, có tiêu đề', () => {
  const lines = Array.from({ length: 15 }, (_, i) => `Người: tin ${i}`)
  const out = tailTranscript(lines)
  expect(out.startsWith('Đoạn hội thoại ngay trước bản tóm tắt (nguyên văn):')).toBe(true)
  expect(out).toContain('tin 14')
  expect(out).not.toContain('tin 4\n')
  const long = tailTranscript([`Bot: ${'a'.repeat(40_000)}`, 'Người: cuối'])
  expect(long.length).toBeLessThanOrEqual(32_000 + 100)
  expect(long).toContain('Người: cuối')
})

test('summarizedSince: chỉ tính bản tóm tắt ghi từ mốc bắt đầu tóm tắt sẵn', () => {
  const session = (types: string[]) => ({ seq: types.length, eventAt: (i: number) => ({ type: types[i] }) })
  // Bản tóm tắt cũ trước mốc: không tính.
  expect(summarizedSince(session(['user/message', 'compaction/summary', 'assistant/message']), 3)).toBe(false)
  // Lời nén đã ghi bản tóm tắt rồi mới bị huỷ (event sau mốc): tính, để vẫn nối đuôi.
  expect(summarizedSince(session(['user/message', 'assistant/message', 'compaction/start', 'compaction/summary']), 2)).toBe(true)
  expect(summarizedSince(session(['user/message', 'assistant/message', 'compaction/start']), 2)).toBe(false)
})
