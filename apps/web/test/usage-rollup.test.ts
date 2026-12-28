import { expect, test } from 'vitest'
import { KINDS, kbLabel, applyFilters, bucketContains, cacheShare, finding, groupBy, modelParts, periodLabel, series, todayIn, totals, windowOf } from '../src/settings/usage/rollup.ts'

const r = (o: object) => ({ period: '2026-11-03', botId: 'lan', model: 'c1/m1', kind: 'turn', inputTokens: 10, outputTokens: 2, cacheReadTokens: 90, cacheWriteTokens: 0, calls: 1, units: 0, costUsd: 0, unpricedCalls: 0, estimatedCalls: 0, ...o })
const name = (_d: string, k: string) => k

test('Token không gồm cache; tỉ lệ cache tính trên đầu vào', () => {
  const t = totals([r({}), r({ inputTokens: 30, cacheWriteTokens: 4 })])
  expect(t).toMatchObject({ token: 44, input: 40, output: 4, cacheRead: 180, cacheWrite: 4, calls: 2 })
  expect(cacheShare(t)).toBeCloseTo(180 / 220)
  expect(cacheShare(totals([]))).toBeNull()
})

test('lọc theo bot rồi nhóm theo loại; nhóm cùng chiều thì bỏ lọc chiều đó để vẫn thấy các dòng khác', () => {
  const rows = [r({}), r({ kind: 'compaction', inputTokens: 5 }), r({ botId: 'tin', inputTokens: 100 })]
  expect(groupBy(applyFilters(rows, { bot: 'lan' }), 'kind').map((g) => g.key)).toEqual(['turn', 'compaction'])
  expect(groupBy(applyFilters(rows, { bot: 'lan' }, 'bot'), 'bot').map((g) => g.key)).toEqual(['tin', 'lan'])
  expect(applyFilters(rows, { period: '2026-11-04' })).toEqual([])
})

test('kỳ không có lời gọi vẫn có cột, số là 0', () => {
  const s = series([r({})], ['2026-11-02', '2026-11-03', '2026-11-04'])
  expect(s.map((x) => x.total.token)).toEqual([0, 12, 0])
})

test('cửa sổ: 30 ngày, 12 tuần từ thứ Hai, 12 tháng; lùi một bước đúng một cửa sổ', () => {
  expect(windowOf('day', '2026-11-30', 0)).toMatchObject({ from: '2026-11-01', to: '2026-11-30' })
  expect(windowOf('day', '2026-11-30', 0).periods).toHaveLength(30)
  expect(windowOf('day', '2026-11-30', 1).to).toBe('2026-10-31')
  const w = windowOf('week', '2026-12-02', 0)
  expect(w.periods).toHaveLength(12)
  expect(w.to).toBe('2026-11-30')
  expect(new Date(`${w.from}T00:00:00Z`).getUTCDay()).toBe(1)
  expect(windowOf('week', '2026-12-02', 1).to).toBe('2026-09-07')
  expect(windowOf('month', '2026-11-30', 0)).toMatchObject({ from: '2025-12-01', to: '2026-11-01' })
  expect(windowOf('month', '2026-03-31', 1).to).toBe('2025-03-01')
})

test('câu phát hiện lấy từ số đang xem; một dòng chiếm trọn hoặc không có số thì không nói', () => {
  const zeroCache = { outputTokens: 0, cacheReadTokens: 0 }
  const rows = [r({ inputTokens: 60, ...zeroCache }), r({ botId: 'tin', inputTokens: 40, ...zeroCache })]
  expect(finding(rows, {}, name)).toBe('lan dùng nhiều nhất, 60% token trong khoảng này. 0% đầu vào được đọc lại từ cache.')
  expect(finding(rows.slice(0, 1), {}, name)).toBe('0% đầu vào được đọc lại từ cache.')
  expect(finding(rows, { bot: 'lan' }, name)).toBe('0% đầu vào được đọc lại từ cache.')
  expect(finding([r({}), r({ kind: 'vision', inputTokens: 90 })], { bot: 'lan' }, name)).toContain('lan: vision chiếm 88% token')
  expect(finding([], {}, name)).toBe('')
})

test('ngày hôm nay theo múi giờ người xem; nhãn kỳ; mốc nằm trong kỳ nào', () => {
  expect(todayIn('Asia/Ho_Chi_Minh', new Date('2026-11-09T18:30:00Z'))).toBe('2026-11-10')
  expect(periodLabel('week', '2026-11-02')).toBe('Tuần 02/11 – 08/11')
  expect(periodLabel('month', '2026-11-01')).toBe('Tháng 11/2026')
  expect(bucketContains('week', '2026-11-02', '2026-11-04')).toBe(true)
  expect(bucketContains('day', '2026-11-03', '2026-11-04')).toBe(false)
})

test('tách model theo dấu gạch đầu tiên, tên model có thể chứa gạch', () => {
  expect(modelParts('c1/org/m:free')).toEqual({ credId: 'c1', id: 'org/m:free' })
  expect(modelParts('unknown')).toEqual({ credId: null, id: 'unknown' })
})

test('tiền cộng theo dòng; chưa có giá và ước tính đếm riêng', () => {
  const t = totals([r({ costUsd: 0.5, estimatedCalls: 1 }), r({ costUsd: 0.25, unpricedCalls: 2 })])
  expect(t).toMatchObject({ cost: 0.75, unpriced: 2, estimated: 1 })
  expect(series([r({ costUsd: 1 })], ['2026-11-03'])[0].total.cost).toBe(1)
})

test('NC6b: loại kb_librarian có nhãn Thủ thư', () => {
  expect(KINDS.kb_librarian?.label).toBe('Thủ thư')
})

test('NC23a: bot:skill-draft và bot:suggest có nhãn riêng', () => {
  expect(kbLabel({ kb: [] } as never, 'bot:skill-draft')).toEqual({ name: 'Nháp skill', sub: null })
  expect(kbLabel({ kb: [] } as never, 'bot:suggest')).toEqual({ name: 'Gợi ý', sub: null })
})

test('NC20: bot:improve có nhãn Cải thiện bot, loại bot_improve cũng vậy', () => {
  expect(kbLabel({ kb: [] } as never, 'bot:improve')).toEqual({ name: 'Cải thiện bot', sub: null })
  expect(KINDS.bot_improve?.label).toBe('Cải thiện bot')
})

test('GĐ 2: router chọn bot có nhãn riêng', () => {
  expect(KINDS.group_route).toEqual({ label: 'Chọn bot trong nhóm', hint: 'Model phụ chọn bot trả lời tin không gọi ai' })
  expect(kbLabel({ kb: [] } as never, 'bot:group-route')).toEqual({ name: 'Chọn bot trong nhóm', sub: null })
})
