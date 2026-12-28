import { schema } from '@aris/db'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, orgId: string, spaceId: string, botId: string
const row = (over: Partial<typeof schema.usageRecord.$inferInsert>) => ({ orgId, spaceId, botId, model: 'c1/m1', kind: 'turn', inputTokens: 10, outputTokens: 2, cacheReadTokens: 100, cacheWriteTokens: 1, createdAt: new Date('2026-11-03T05:00:00Z'), ...over })
const day = (d: string) => ({ grain: 'day' as const, from: d, to: d })

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Khác'))
  orgId = (await a.me.get()).org.id
  const bot = (await a.bots.list({}))[0]
  botId = bot.id; spaceId = bot.spaceId
})
afterAll(async () => { await api?.close() })

test('gộp theo ngày, tách đầu vào, đầu ra, cache, đếm lời gọi', async () => {
  await api.deps.systemDb.insert(schema.usageRecord).values([row({}), row({}), row({ kind: 'compaction' })])
  const r = await a.usage.report(day('2026-11-03'))
  expect(r.rows.find((x) => x.kind === 'turn')).toMatchObject({ period: '2026-11-03', botId, model: 'c1/m1', inputTokens: 20, outputTokens: 4, cacheReadTokens: 200, cacheWriteTokens: 2, calls: 2 })
  expect(r.rows.find((x) => x.kind === 'compaction')).toMatchObject({ calls: 1 })
  expect(r.bots).toEqual([expect.objectContaining({ id: botId, archived: false, spaceName: 'Cá nhân' })])
})

test('kỳ tính theo múi giờ người xem, không theo UTC', async () => {
  // 18:30 UTC ngày 09/11 là 01:30 ngày 10/11 ở Việt Nam
  await api.deps.systemDb.insert(schema.usageRecord).values(row({ createdAt: new Date('2026-11-09T18:30:00Z') }))
  expect((await a.usage.report(day('2026-11-10'))).rows).toHaveLength(1)
  expect((await a.usage.report(day('2026-11-09'))).rows).toHaveLength(0)
})

test('tuần bắt đầu thứ Hai, tháng bắt đầu ngày 1; to là kỳ cuối, tính trọn kỳ đó', async () => {
  await api.deps.systemDb.insert(schema.usageRecord).values(row({ createdAt: new Date('2026-12-16T05:00:00Z') })) // thứ Tư
  expect((await a.usage.report({ grain: 'week', from: '2026-12-14', to: '2026-12-14' })).rows[0].period).toBe('2026-12-14')
  expect((await a.usage.report({ grain: 'month', from: '2026-12-01', to: '2026-12-01' })).rows[0].period).toBe('2026-12-01')
})

test('tổng vượt 2 tỉ không báo lỗi tràn số', async () => {
  const big = { inputTokens: 2_000_000_000, cacheReadTokens: 2_000_000_000 }
  await api.deps.systemDb.insert(schema.usageRecord).values([row({ ...big, createdAt: new Date('2027-01-05T05:00:00Z') }), row({ ...big, createdAt: new Date('2027-01-05T06:00:00Z') })])
  const r = await a.usage.report(day('2027-01-05'))
  expect(r.rows[0]).toMatchObject({ inputTokens: 4_000_000_000, cacheReadTokens: 4_000_000_000 })
})

test('owner thấy cả công ty; thành viên chỉ thấy space mình thuộc về; tổ chức khác không thấy gì', async () => {
  expect((await a.usage.report(day('2026-11-03'))).scope).toBe('org')
  expect((await b.usage.report(day('2026-11-03'))).rows).toEqual([])
  await a.members.invite({ email: 'bao@anphat.vn', role: 'member' })
  const bao = rpcClient(api, await api.signUp('bao@anphat.vn', 'Bảo'))
  const seen = await bao.usage.report(day('2026-11-03'))
  expect(seen).toMatchObject({ scope: 'spaces', rows: [], bots: [] })
  const own = (await bao.bots.list({}))[0]
  await api.deps.systemDb.insert(schema.usageRecord).values(row({ botId: own.id, spaceId: own.spaceId }))
  const mine = await bao.usage.report(day('2026-11-03'))
  expect(mine.rows.map((x) => x.botId)).toEqual([own.id])
  expect(mine.bots.map((x) => x.id)).toEqual([own.id])
  expect((await a.usage.report(day('2026-11-03'))).rows.map((x) => x.botId)).toContain(own.id)
})

test('bot đã lưu trữ vẫn có tên; không trả khoá của nhà cung cấp', async () => {
  const { id } = await a.bots.create({ spaceId, name: 'Lưu trữ' })
  await api.deps.systemDb.insert(schema.usageRecord).values(row({ botId: id, createdAt: new Date('2026-11-20T05:00:00Z') }))
  await a.bots.archive({ id })
  const r = await a.usage.report(day('2026-11-20'))
  expect(r.bots.find((x) => x.id === id)).toMatchObject({ archived: true })
  expect(JSON.stringify(r)).not.toMatch(/apiKey|keyHint/)
})

test('khoảng xem quá rộng hoặc ngược thì bị từ chối', async () => {
  await expect(a.usage.report({ grain: 'day', from: '2020-01-01', to: '2026-11-03' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.usage.report({ grain: 'day', from: '2026-11-03', to: '2026-11-01' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('bot đã xoá: không trả tên cho ai, admin cũng như thành viên, để màn Usage ghi Bot đã xoá', async () => {
  const { id } = await a.bots.create({ spaceId, name: 'Xoá Hẳn' })
  await api.deps.systemDb.insert(schema.usageRecord).values(row({ botId: id, createdAt: new Date('2026-11-21T05:00:00Z') }))
  await a.bots.remove({ id, memory: 'delete' })
  const r = await a.usage.report(day('2026-11-21'))
  expect(r.scope).toBe('org')
  expect(r.rows.map((x) => x.botId)).toContain(id)
  expect(r.bots.find((x) => x.id === id)).toBeUndefined()
})

test('NC6: dòng embedding của Kho (bot_id kb:<bộ>) trả kèm tên bộ để màn Usage hiện "Kho kiến thức"; bộ công ty có cờ org', async () => {
  const sp = (await a.kb.create({ spaceId, name: 'Sổ tay' })).id
  const og = (await a.admin.kb.create({ name: 'Quy chế', scope: { all: true, spaceIds: [], departmentIds: [] } })).id
  await api.deps.systemDb.insert(schema.usageRecord).values([
    row({ botId: `kb:${sp}`, kind: 'embedding', model: 'c1/emb', createdAt: new Date('2026-08-03T05:00:00Z') }),
    row({ botId: `kb:${og}`, spaceId: '', kind: 'embedding', model: 'c1/emb', createdAt: new Date('2026-08-03T05:00:00Z') }),
    row({ botId: 'kb:try', kind: 'embedding', model: 'c1/emb', createdAt: new Date('2026-08-03T05:00:00Z') }),
  ])
  const r = await a.usage.report(day('2026-08-03'))
  expect(r.kb?.sort((x, y) => x.name.localeCompare(y.name))).toEqual([{ id: og, name: 'Quy chế', org: true }, { id: sp, name: 'Sổ tay', org: false }])
  expect(r.rows.map((x) => x.botId).sort()).toEqual([`kb:${og}`, `kb:${sp}`, 'kb:try'].sort())
})
