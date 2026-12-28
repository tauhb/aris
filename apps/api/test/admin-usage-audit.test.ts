// Trang quản trị (GĐ 5D): Usage theo người và Nhật ký quản trị.
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { DEFAULT_TIMEZONE, schema } from '@aris/db'
import { KB_BACKGROUND_USER, monthNow } from '../src/admin/usage.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let minh: ReturnType<typeof rpcClient>, hung: ReturnType<typeof rpcClient>, lan: ReturnType<typeof rpcClient>, thao: ReturnType<typeof rpcClient>, other: ReturnType<typeof rpcClient>
let minhId: string, hungId: string, lanId: string, thaoId: string, orgId: string, otherOrg: string, salesBot: string, ketoan: string, kinhdoanh: string
let mai: string, tu: string, otherBot: string

type Usage = Partial<typeof schema.usageRecord.$inferInsert> & { botId: string; createdAt: Date }
const usage = (rows: Usage[]) => api.deps.systemDb.insert(schema.usageRecord).values(rows.map((r) => ({
  orgId, spaceId: salesBot, kind: 'turn', model: 'm', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...r,
})))

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh'))
  for (const e of ['hung@anphat.vn', 'lan@anphat.vn', 'thao@anphat.vn']) await minh.members.invite({ email: e, role: 'member' })
  hung = rpcClient(api, await api.signUp('hung@anphat.vn', 'Hùng'))
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  thao = rpcClient(api, await api.signUp('thao@anphat.vn', 'Thảo'))
  other = rpcClient(api, await api.signUp('chu@khac.vn', 'Chủ khác'))
  minhId = (await minh.me.get()).user.id; hungId = (await hung.me.get()).user.id; lanId = (await lan.me.get()).user.id; thaoId = (await thao.me.get()).user.id
  orgId = (await minh.me.get()).org.id; otherOrg = (await other.me.get()).org.id
  await minh.admin.members.setRole({ userId: hungId, role: 'admin' })
  salesBot = (await minh.spaces.create({ name: 'Bán hàng', userIds: [lanId, thaoId] })).id
  ketoan = (await minh.admin.departments.create({ name: 'Kế toán' })).id
  kinhdoanh = (await minh.admin.departments.create({ name: 'Kinh doanh' })).id
  await minh.admin.members.setDepartments({ userId: thaoId, departmentIds: [kinhdoanh, ketoan] })
  mai = (await lan.bots.create({ spaceId: salesBot, name: 'Mai', mascot: 'lam' })).id
  tu = (await thao.bots.create({ spaceId: salesBot, name: 'Tú', mascot: 'aris' })).id
  const os = (await other.spaces.create({ name: 'Khác' })).id
  otherBot = (await other.bots.create({ spaceId: os, name: 'Ngoài', mascot: 'aris' })).id
  const oct = (d: number, h = 3) => new Date(Date.UTC(2026, 9, d, h))
  await usage([
    // Thảo nhắn Mai: một lượt (hai dòng cùng run), token gồm cả cache.
    { botId: mai, runId: 'r1', userId: thaoId, inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 1, createdAt: oct(2) },
    { botId: mai, runId: 'r1', userId: thaoId, kind: 'subagent', inputTokens: 10, createdAt: oct(2) },
    // Thảo nhắn Tú; giờ VN đã sang 01/10 (UTC còn 30/09).
    { botId: tu, runId: 'r4', userId: thaoId, inputTokens: 7, createdAt: new Date(Date.UTC(2026, 8, 30, 18)) },
    // Dòng cũ chưa có user_id: quy về chủ bot (Lan).
    { botId: mai, runId: 'r2', inputTokens: 50, outputTokens: 10, createdAt: oct(5) },
    { botId: mai, runId: 'r3', inputTokens: 1, outputTokens: 1, createdAt: oct(31, 10) },
    { botId: mai, runId: null, kind: 'vision', inputTokens: 3, createdAt: oct(6) },
    // Ngoài tháng (VN 01/11) và công ty khác: không tính.
    { botId: mai, runId: 'r5', userId: thaoId, inputTokens: 999, createdAt: new Date(Date.UTC(2026, 9, 31, 18)) },
    { botId: otherBot, orgId: otherOrg, spaceId: os, runId: 'r6', userId: thaoId, inputTokens: 999, createdAt: oct(3) },
  ])
}, 180_000)
afterAll(async () => { await api?.close() })

test('usage theo người: lượt là số run khác nhau của dòng turn, token gồm vào + ra + cache; dòng cũ quy về chủ bot; phòng ban, bot; chi phí 0 khi dòng chưa có tiền', async () => {
  const r = await minh.admin.usage({ month: '2026-10' })
  expect(r.totals).toEqual({ turns: 4, tokens: 126 + 10 + 7 + 60 + 2 + 3, people: 2, costUsd: 0 })
  expect(r.rows).toEqual([
    { userId: thaoId, name: 'Thảo', departments: ['Kế toán', 'Kinh doanh'], bots: [{ id: mai, name: 'Mai', mascot: 'lam' }, { id: tu, name: 'Tú', mascot: 'aris' }], turns: 2, tokens: 143, readChars: 0, createChars: 0, sttSeconds: 0, costUsd: 0 },
    { userId: lanId, name: 'Lan', departments: [], bots: [{ id: mai, name: 'Mai', mascot: 'lam' }], turns: 2, tokens: 65, readChars: 0, createChars: 0, sttSeconds: 0, costUsd: 0 },
  ])
  expect((await minh.admin.usage({ month: '2026-11' })).rows).toEqual([{ userId: thaoId, name: 'Thảo', departments: ['Kế toán', 'Kinh doanh'], bots: [{ id: mai, name: 'Mai', mascot: 'lam' }], turns: 1, tokens: 999, readChars: 0, createChars: 0, sttSeconds: 0, costUsd: 0 }])
  expect(await minh.admin.usage({ month: '2026-08' })).toEqual({ totals: { turns: 0, tokens: 0, people: 0, costUsd: 0 }, rows: [], money: { currency: 'USD', vndPerUsd: null } })
  await expect(minh.admin.usage({ month: '2026-13' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // Công ty khác chỉ thấy dòng của mình.
  expect((await other.admin.usage({ month: '2026-10' })).totals).toEqual({ turns: 1, tokens: 999, people: 1, costUsd: 0 })
})

test('NC15b: tháng của Usage theo người theo múi giờ công ty (như trần), không theo múi giờ người xem', async () => {
  // Người xem ở Los Angeles: 2026-10-31T18:00Z còn là 31/10 ở đó, nhưng đã là 01/11 theo giờ công ty (Hồ Chí Minh).
  await api.deps.systemDb.insert(schema.userProfile).values({ userId: minhId, orgId, timezone: 'America/Los_Angeles' })
    .onConflictDoUpdate({ target: schema.userProfile.userId, set: { timezone: 'America/Los_Angeles' } })
  try {
    expect((await minh.admin.usage({ month: '2026-11' })).totals.tokens).toBe(999)
    expect((await minh.admin.usage({ month: '2026-10' })).totals.tokens).toBe(126 + 10 + 7 + 60 + 2 + 3)
  } finally {
    await api.deps.systemDb.update(schema.userProfile).set({ timezone: null }).where(eq(schema.userProfile.userId, minhId))
  }
})

test('Tổng quan và Usage theo người cùng công thức, cùng khoảng: số tháng này khớp nhau (token gồm cache, lượt là số run)', async () => {
  const now = new Date()
  const os = (await api.deps.systemDb.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, otherBot)))[0]!.spaceId
  const otherId = (await other.me.get()).user.id
  await usage([
    { botId: otherBot, orgId: otherOrg, spaceId: os, runId: 'n1', userId: otherId, inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 1, createdAt: now },
    { botId: otherBot, orgId: otherOrg, spaceId: os, runId: 'n1', userId: otherId, kind: 'subagent', inputTokens: 4, createdAt: now },
    { botId: otherBot, orgId: otherOrg, spaceId: os, runId: 'n2', inputTokens: 2, createdAt: now }, // dòng cũ: quy về chủ bot
  ])
  const o = await other.admin.overview({})
  const u = await other.admin.usage({ month: monthNow(DEFAULT_TIMEZONE, now) })
  expect(o.month).toEqual({ tokens: 122, turns: 2, costUsd: 0 })
  expect(o.month).toEqual({ tokens: u.totals.tokens, turns: u.totals.turns, costUsd: u.totals.costUsd })
  expect(o.byPerson).toEqual(u.rows.map((r) => ({ userId: r.userId, name: r.name, tokens: r.tokens, costUsd: r.costUsd })))
})

test('embedding Kho chạy nền (không có người) là dòng riêng "Kho kiến thức (nền)", tính vào tổng của Usage và Tổng quan; dòng có người thêm nguồn tính cho người đó', async () => {
  const now = new Date()
  const os = (await api.deps.systemDb.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, otherBot)))[0]!.spaceId
  const otherId = (await other.me.get()).user.id
  const month = monthNow(DEFAULT_TIMEZONE, now)
  const before = await other.admin.usage({ month })
  await usage([
    { botId: 'kb:kho-cong-ty', orgId: otherOrg, spaceId: '', kind: 'embedding', userId: null, inputTokens: 30, createdAt: now },
    { botId: 'kb:kho-space', orgId: otherOrg, spaceId: os, kind: 'embedding', userId: otherId, inputTokens: 8, createdAt: now },
  ])
  const u = await other.admin.usage({ month })
  expect(u.totals).toEqual({ turns: before.totals.turns, tokens: before.totals.tokens + 38, people: before.totals.people, costUsd: before.totals.costUsd })
  expect(u.rows.find((r) => r.userId === KB_BACKGROUND_USER)).toEqual({ userId: KB_BACKGROUND_USER, name: 'Kho kiến thức (nền)', departments: [], bots: [], turns: 0, tokens: 30, readChars: 0, createChars: 0, sttSeconds: 0, costUsd: 0 })
  expect(u.rows.find((r) => r.userId === otherId)!.tokens).toBe(before.rows.find((r) => r.userId === otherId)!.tokens + 8)
  const o = await other.admin.overview({})
  expect(o.month).toEqual({ tokens: u.totals.tokens, turns: u.totals.turns, costUsd: u.totals.costUsd })
  expect(o.byPerson).toContainEqual({ userId: KB_BACKGROUND_USER, name: 'Kho kiến thức (nền)', tokens: 30, costUsd: 0 })
})

test('nhật ký: lọc theo người, thao tác, khoảng ngày; phân trang bằng before; tên đối tượng hiện tại, đối tượng đã xoá là id gốc', async () => {
  await hung.admin.departments.rename({ id: kinhdoanh, name: 'Kinh doanh miền Bắc' })
  const ev = (v: Partial<typeof schema.auditEvent.$inferInsert> & { createdAt: Date }) => ({ orgId, actorUserId: minhId, action: 'policy.set', targetKind: 'app', targetId: 'composio:hubspot', detail: {}, ...v })
  await api.deps.systemDb.insert(schema.auditEvent).values([
    ev({ createdAt: new Date('2026-10-01T02:00:00Z'), detail: { appKey: 'composio:hubspot', label: 'HubSpot' } }),
    ev({ createdAt: new Date('2026-10-02T02:00:00Z'), action: 'bot.transfer', targetKind: 'bot', targetId: 'bot-da-xoa', detail: { from: lanId, to: thaoId } }),
    ev({ createdAt: new Date('2026-10-03T02:00:00Z'), action: 'bot.transfer', targetKind: 'bot', targetId: mai, detail: { from: lanId, to: thaoId } }),
    ev({ createdAt: new Date('2026-10-04T02:00:00Z'), action: 'org.search', targetKind: 'org', targetId: orgId, detail: { source: 'brave' } }),
    ev({ createdAt: new Date('2026-10-05T16:30:00Z'), action: 'member.role', targetKind: 'user', targetId: hungId, detail: { from: 'member', to: 'admin' } }),
    ev({ orgId: otherOrg, createdAt: new Date('2026-10-03T02:00:00Z'), action: 'bot.transfer', targetKind: 'bot', targetId: otherBot }),
  ])
  const all = await minh.admin.audit({ limit: 200 })
  expect(all.next).toBeNull()
  const names = Object.fromEntries(all.items.map((i) => [`${i.action}:${i.targetName}`, i]))
  expect(Object.keys(names)).toEqual(expect.arrayContaining([
    'policy.set:HubSpot', 'bot.transfer:bot-da-xoa', 'bot.transfer:Mai', `org.search:${(await minh.me.get()).org.name}`, 'member.role:Hùng', 'department.rename:Kinh doanh miền Bắc', 'department.create:Kế toán',
  ]))
  expect(all.items.some((i) => i.targetName === 'Ngoài')).toBe(false)
  // Mới nhất trước.
  const at = all.items.map((i) => new Date(i.at).getTime())
  expect([...at].sort((a, b) => b - a)).toEqual(at)
  // Theo người làm, thao tác.
  expect((await minh.admin.audit({ actorId: hungId, limit: 50 })).items.map((i) => `${i.actorName}:${i.action}`)).toEqual(['Hùng:department.rename'])
  expect((await minh.admin.audit({ action: 'bot.transfer', limit: 50 })).items.map((i) => i.targetName)).toEqual(['Mai', 'bot-da-xoa'])
  // Khoảng ngày theo giờ VN: 05/10 16:30Z là 05/10 23:30 VN; 01/10 02:00Z là 01/10.
  expect((await minh.admin.audit({ from: '2026-10-02', to: '2026-10-05', limit: 50 })).items.map((i) => i.action)).toEqual(['member.role', 'org.search', 'bot.transfer', 'bot.transfer'])
  expect((await minh.admin.audit({ from: '2026-10-06', to: '2026-10-31', limit: 50 })).items).toEqual([])
  expect((await minh.admin.audit({ to: '2026-10-01T02:00:00.000Z', limit: 50 })).items.map((i) => i.targetName)).toEqual(['HubSpot'])
  await expect(minh.admin.audit({ from: 'hom-qua', limit: 50 })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // Phân trang: trang sau bắt đầu ngay sau dòng cuối trang trước, không trùng, không sót.
  const p1 = await minh.admin.audit({ limit: 3 })
  expect(p1.items).toHaveLength(3)
  expect(p1.next).toBe(p1.items[2]!.id)
  const p2 = await minh.admin.audit({ limit: 3, before: p1.next! })
  const rest: string[] = []
  let cur: typeof p2 = p2
  for (;;) { rest.push(...cur.items.map((i) => i.id)); if (!cur.next) break; cur = await minh.admin.audit({ limit: 3, before: cur.next }) }
  expect([...p1.items.map((i) => i.id), ...rest]).toEqual(all.items.map((i) => i.id))
  // Mốc của công ty khác: BAD_REQUEST.
  const [foreign] = await api.deps.systemDb.select({ id: schema.auditEvent.id }).from(schema.auditEvent).where(eq(schema.auditEvent.orgId, otherOrg))
  await expect(minh.admin.audit({ limit: 3, before: foreign!.id })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('nhật ký: trần chung mỗi người, module và giá lấy tên đối tượng trong detail, không lấy tên công ty', async () => {
  const row = (action: string, detail: Record<string, unknown>) => ({ orgId, actorUserId: minhId, action, targetKind: 'org', targetId: orgId, detail })
  await api.deps.systemDb.insert(schema.auditEvent).values([
    row('budget.set', { scope: 'user_default', amount: 5 }),
    row('budget.set', { scope: 'org', amount: 50 }),
    row('feature.set', { key: 'customer_care', label: 'Chăm sóc khách', before: true, after: false }),
    row('price.set', { name: 'mock-a', credentialId: null }),
    row('price.reset', { name: 'mock-b', credentialId: null }),
  ])
  const org = (await minh.me.get()).org.name
  const names = async (action: string) => (await minh.admin.audit({ action, limit: 50 })).items.map((i) => i.targetName).sort()
  expect(await names('budget.set')).toEqual([org, 'mỗi người (mức chung)'].sort())
  expect(await names('feature.set')).toEqual(['Chăm sóc khách'])
  expect(await names('price.set')).toEqual(['mock-a'])
  expect(await names('price.reset')).toEqual(['mock-b'])
})
