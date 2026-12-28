// Lời gọi web của bridge về runtime (web_fetch, web_search): huỷ gửi đúng loại tin huỷ, mất kết nối và chưa nối runtime trả lỗi provider.
import { expect, test } from 'vitest'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { runtimeWeb } from '../bridge/index.js'

type Msg = { type: string; callId: string; [k: string]: unknown }
function setup(online = true) {
  const sent: Msg[] = []
  const web = runtimeWeb((m: Msg) => { if (!online) return false; sent.push(m); return true })
  return { sent, web }
}

test('web_search gửi từng câu; kết quả cùng callId trả về cho tool', async () => {
  const { sent, web } = setup()
  const p = web.search('giá vàng', 8)
  expect(sent).toEqual([{ type: 'web.search', callId: expect.any(String), query: 'giá vàng', maxResults: 8 }])
  web.result({ type: 'web.search.result', callId: sent[0]!.callId, ok: true, result: { content: 'Nguồn: Brave', sources: [], truncated: false } })
  await expect(p).resolves.toEqual({ content: 'Nguồn: Brave', sources: [], truncated: false })
  expect(web.size).toBe(0)
})

test('huỷ web_search gửi web.search.cancel (web_fetch gửi web.cancel), trả WEB_ABORTED ngay, kết quả đến sau bị bỏ', async () => {
  const { sent, web } = setup()
  const ac = new AbortController(), af = new AbortController()
  const p = web.search('x', 8, ac.signal)
  const f = web.fetch('https://vd.vn', af.signal)
  ac.abort(); af.abort()
  await expect(p).rejects.toMatchObject({ code: 'WEB_ABORTED', message: '[WEB_ABORTED] web_search đã bị huỷ' })
  await expect(f).rejects.toMatchObject({ code: 'WEB_ABORTED' })
  expect(sent.map((m) => m.type)).toEqual(['web.search', 'web.fetch', 'web.search.cancel', 'web.cancel'])
  expect(sent[2]!.callId).toBe(sent[0]!.callId)
  expect(sent[3]!.callId).toBe(sent[1]!.callId)
  web.result({ type: 'web.search.result', callId: sent[0]!.callId, ok: true, result: {} })
  expect(web.size).toBe(0)
  // Đã huỷ từ trước thì không gửi gì.
  await expect(web.search('y', 8, ac.signal)).rejects.toMatchObject({ code: 'WEB_ABORTED' })
  expect(sent).toHaveLength(4)
})

test('mất kết nối: mọi lời gọi web đang chờ lỗi WEB_PROVIDER_ERROR', async () => {
  const { web } = setup()
  const a = web.search('a', 8), b = web.search('b', 8), f = web.fetch('https://vd.vn')
  web.failAll()
  for (const p of [a, b, f]) await expect(p).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR', message: '[WEB_PROVIDER_ERROR] mất kết nối runtime' })
  expect(web.size).toBe(0)
})

test('chưa nối runtime: trả "runtime chưa sẵn sàng"; lỗi của runtime giữ nguyên mã và lời', async () => {
  const off = setup(false)
  await expect(off.web.search('a', 8)).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR', message: '[WEB_PROVIDER_ERROR] runtime chưa sẵn sàng' })
  expect(off.web.size).toBe(0)
  const { sent, web } = setup()
  const p = web.search('a', 8)
  web.result({ type: 'web.search.result', callId: sent[0]!.callId, ok: false, code: 'WEB_SEARCH_UNAVAILABLE', message: '[WEB_SEARCH_UNAVAILABLE] Không tìm được: Brave: HTTP 500' })
  await expect(p).rejects.toMatchObject({ name: 'WebError', code: 'WEB_SEARCH_UNAVAILABLE', message: '[WEB_SEARCH_UNAVAILABLE] Không tìm được: Brave: HTTP 500' })
})
