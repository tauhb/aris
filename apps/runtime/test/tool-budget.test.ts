// Bộ cắt ngân sách của bridge: phiên khách không ghi kho, nguồn nhiễm đi kèm, lỗi kho không làm lộ toàn văn, value không phải chuỗi đi nguyên.
import { expect, test, vi } from 'vitest'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { createBudgeter, cutsValue, viewResult } from '../bridge/index.js'

const LONG = `DAU${'y'.repeat(20_000)}CUOI`
const exec = (name: string, args: unknown = {}) => ({ name, arguments: args, agent: { session: { id: 'bot-b1#1' } } })

test('phiên khách: chỉ cắt, không ghi kho, chân không nhắc read_result', async () => {
  const put = vi.fn()
  const out = await createBudgeter({ put })(exec('recall_memory'), [{ type: 'text', text: LONG }], 'b1!th1')
  expect(put).not.toHaveBeenCalled()
  expect(out).toHaveLength(1)
  expect(out[0].text.length).toBeLessThan(8200)
  expect(out[0].text).toMatch(/\[Đã cắt bớt, [\d.]+ ký tự\.\]$/)
  expect(out[0].text).not.toContain('read_result')
})

test('phiên thường: ghi kho kèm nguồn nhiễm của lời gọi gốc', async () => {
  const put = vi.fn(async () => 'abcd1234')
  const out = await createBudgeter({ put })(exec('web_fetch', { url: 'x' }), [{ type: 'text', text: LONG }], 'b1')
  expect(put).toHaveBeenCalledWith('bot-b1#1', LONG, 'web')
  expect(out[0].text).toContain('id=abcd1234')
})

test('lệnh shell tải từ mạng: kho ghi kèm nguồn do cửa duyệt báo', async () => {
  const put = vi.fn(async () => 'abcd1234')
  await createBudgeter({ put })(exec('shell', { command: 'curl u' }), [{ type: 'text', text: LONG }], 'b1', 'web')
  expect(put).toHaveBeenCalledWith('bot-b1#1', LONG, 'web')
})

test('kho lỗi: vẫn trả bản cắt, không bao giờ toàn văn', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const out = await createBudgeter({ put: async () => { throw new Error('đầy đĩa') } })(exec('recall_memory'), [{ type: 'text', text: LONG }], 'b1')
  warn.mockRestore()
  expect(out[0].text.length).toBeLessThan(8200)
  expect(out[0].text).toContain('[Không lưu được toàn văn]')
})

test('value: chỉ chuỗi dài bị cắt; object và mảng dài đi nguyên', () => {
  expect(cutsValue(LONG)).toBe(true)
  expect(cutsValue('ngắn')).toBe(false)
  expect(cutsValue({ content: LONG, sources: [] })).toBe(false)
  expect(cutsValue([LONG])).toBe(false)
})

test('kết quả use_tool/find_tool dài: kho nhớ nguồn nhiễm "kết nối"', async () => {
  for (const name of ['use_tool', 'find_tool']) {
    const put = vi.fn(async () => 'abcd1234')
    await createBudgeter({ put })(exec(name, { tool: 'x' }), [{ type: 'text', text: LONG }], 'b1')
    expect(put).toHaveBeenCalledWith('bot-b1#1', LONG, 'kết nối')
  }
})

test('read_result: kết quả có nhiễm thì báo run.taint trước khi trả; báo lỗi thì không trả nội dung', async () => {
  const results = { get: async () => ({ text: 'NOI-DUNG', taint: 'kết nối' }) }
  const taint = vi.fn(async () => ({ ok: true }))
  expect(await viewResult(results, 's', { id: 'abcd1234', search: 'NOI' }, taint)).toContain('NOI-DUNG')
  expect(taint).toHaveBeenCalledWith('kết nối')
  const out = await viewResult(results, 's', { id: 'abcd1234', search: 'NOI' }, async () => ({ ok: false }))
  expect(out).toBe('Không đọc được kết quả này lúc này. Thử lại sau.')
  const clean = vi.fn(async () => ({ ok: true }))
  await viewResult({ get: async () => ({ text: 'A' }) }, 's', { id: 'abcd1234', search: 'A' }, clean)
  expect(clean).not.toHaveBeenCalled()
})
