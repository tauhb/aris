import { expect, test } from 'vitest'
import { handleSearchCardCall, SEARCH_CARD_LIMITS, searchCardOf } from '../src/web-search/card.ts'

const id = (t: string) => t

test('searchCardOf: nhiều câu, nối nguồn khác nhau, chỉ nhận nhãn của aris', () => {
  const card = searchCardOf({ queries: ['a', ' b ', ''], content: '### a\n\nNguồn: Brave\n\n### b\n\nNguồn: DuckDuckGo\nNguồn: Brave\nNguồn: <b>x</b>', sources: [{ url: 'https://x.vn/1', title: 'Một' }, { url: 'https://x.vn/2' }] }, id)
  expect(card).toEqual({ kind: 'search', id: expect.any(String), queries: ['a', 'b'], source: 'Brave, DuckDuckGo', resultCount: 2, results: [{ title: 'Một', url: 'https://x.vn/1' }, { title: 'https://x.vn/2', url: 'https://x.vn/2' }] })
})

test('searchCardOf: không có câu thì không đăng; kết quả tối đa 20 nhưng đếm đủ; mọi chuỗi qua redact', () => {
  expect(searchCardOf({ queries: [] }, id)).toBeNull()
  expect(searchCardOf({ queries: 'x' }, id)).toBeNull()
  const sources = Array.from({ length: 25 }, (_, i) => ({ url: `https://x.vn/${i}?k=SECRET`, title: `T${i} SECRET` }))
  const card = searchCardOf({ queries: ['q SECRET'], content: 'Nguồn: Tavily', sources: [...sources, { title: 'không url' }] }, (t) => t.replaceAll('SECRET', '[ẩn]'))!
  expect(card.resultCount).toBe(25)
  expect(card.results).toHaveLength(SEARCH_CARD_LIMITS.results)
  expect(JSON.stringify(card)).not.toContain('SECRET')
  expect(card.queries).toEqual(['q [ẩn]'])
  expect(card.source).toBe('Tavily')
})

test('searchCardOf: bỏ đường dẫn không phải http/https, vẫn đếm đủ; che trước rồi mới cắt', () => {
  const card = searchCardOf({ queries: ['q'], sources: [{ url: 'javascript:alert(1)', title: 'x' }, { url: 'data:text/html,a' }, { url: 'không phải url' }, { url: 'http://a.vn/' }] }, id)!
  expect(card.resultCount).toBe(4)
  expect(card.results).toEqual([{ title: 'http://a.vn/', url: 'http://a.vn/' }])
  // Bí mật nằm vắt qua chỗ cắt 500 ký tự: vẫn được che hết.
  const secret = 'SECRET-0123456789'
  const q = `${'a'.repeat(SEARCH_CARD_LIMITS.query - 5)}${secret}`
  const c2 = searchCardOf({ queries: [q] }, (t) => t.replaceAll(secret, '[ẩn]'))!
  expect(c2.queries[0]).not.toContain('SECRET')
  expect(c2.queries[0]).toContain('[ẩn]')
})

/** DB giả tối thiểu: select().from().where() trả bot có spaceId cho trước (hoặc không có). */
const fakeDb = (spaceId?: string) => ({ select: () => ({ from: () => ({ where: async () => (spaceId ? [{ spaceId }] : []) }) }) }) as never

test('handleSearchCardCall: bot của space khác bị từ chối, không câu tìm thì không đăng; đúng thì đăng vào phiên', async () => {
  const posted: unknown[][] = []
  const projector = { postCard: async (...a: unknown[]) => { posted.push(a); return 'm1' } }
  const call = (args: Record<string, unknown>) => ({ type: 'computer.call' as const, callId: 'c1', botId: 'b1', session: 'b1~t1' as never, runId: 'r1', tool: 'search.card' as const, args })
  const deny = await handleSearchCardCall({ db: fakeDb('s2'), projector, redact: async () => id }, 'space:s1', call({ queries: ['q'] }))
  expect(deny).toMatchObject({ ok: false, text: expect.stringContaining('[DENIED]') })
  const none = await handleSearchCardCall({ db: fakeDb(), projector, redact: async () => id }, 'space:s1', call({ queries: ['q'] }))
  expect(none).toMatchObject({ ok: false, text: expect.stringContaining('[DENIED]') })
  const bad = await handleSearchCardCall({ db: fakeDb('s1'), projector, redact: async () => id }, 'space:s1', call({ queries: [] }))
  expect(bad).toMatchObject({ ok: false, text: expect.stringContaining('[BAD_PARAMS]') })
  expect(posted).toHaveLength(0)
  const ok = await handleSearchCardCall({ db: fakeDb('s1'), projector, redact: async () => id }, 'space:s1', call({ queries: ['q'], content: 'Nguồn: Brave', sources: [{ url: 'https://a.vn', title: 'A' }] }))
  expect(ok).toMatchObject({ ok: true })
  expect(posted).toEqual([['b1~t1', 'r1', expect.objectContaining({ kind: 'search', source: 'Brave', resultCount: 1 })]])
})
