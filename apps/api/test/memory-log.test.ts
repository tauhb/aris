import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { addSuggestion, readMemory, schema, writeMemory } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let a: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>
let aId: string, orgId: string, spaceId: string, aBot: string
beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kế toán' })).id
  aBot = (await a.bots.create({ spaceId, name: 'Kiểm Kho', mascot: 'lam' })).id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  const cId = (await c.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: cId, orgId, role: 'member' })
})
afterAll(async () => { await api?.close() })

const botDoc = () => ({ scope: 'bot' as const, botId: aBot })
const sharedDoc = () => ({ scope: 'shared' as const, spaceId })
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const plusDays = (n: number) => { const d = new Date(`${today()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

test('update nhận exp: đặt, giữ khi không gửi, bỏ bằng null; ngày đã qua thì BAD_REQUEST', async () => {
  const v1 = await a.memory.update({ ...botDoc(), baseRevision: 0, items: [{ text: 'Khuyến mãi tuần này', exp: plusDays(3) }, { text: 'Báo cáo qua Zalo' }] })
  expect(v1.items.map((i) => i.exp)).toEqual([plusDays(3), undefined])
  const v2 = await a.memory.update({ ...botDoc(), baseRevision: v1.revision, items: v1.items.map((i) => ({ id: i.id, text: i.text })) })
  expect(v2.items[0]!.exp).toBe(plusDays(3))
  const v3 = await a.memory.update({ ...botDoc(), baseRevision: v2.revision, items: v2.items.map((i, k) => ({ id: i.id, text: i.text, ...(k === 0 ? { exp: null } : {}) })) })
  expect(v3.items[0]!.exp).toBeUndefined()
  await expect(a.memory.update({ ...botDoc(), baseRevision: v3.revision, items: [{ id: v3.items[0]!.id, text: v3.items[0]!.text, exp: plusDays(-1) }] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'hạn dùng đã qua' })
})

test('changes trả lô mới trước kèm người ghi; undoBatch đảo lô, lần hai BAD_REQUEST; sổ chung cần owner/admin để hoàn tác', async () => {
  const batches = await a.memory.changes({ ...botDoc() })
  expect(batches[0]).toMatchObject({ source: 'user', undone: false, by: { kind: 'user', me: true } })
  expect(batches.at(-1)!.ops.map((o) => o.kind)).toEqual(['add', 'add'])
  const first = batches.at(-1)!
  const r = await a.memory.undoBatch({ ...botDoc(), batchId: first.batchId })
  expect(r.undone).toBeGreaterThan(0)
  expect(r.view.items.some((i) => i.text === 'Báo cáo qua Zalo')).toBe(false)
  await expect(a.memory.undoBatch({ ...botDoc(), batchId: first.batchId })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'lô này đã hoàn tác' })
  const s = await a.memory.update({ ...sharedDoc(), baseRevision: 0, items: [{ text: 'Quy định nghỉ phép' }] })
  const sb = await c.memory.changes({ ...sharedDoc() })
  await expect(c.memory.undoBatch({ ...sharedDoc(), batchId: sb[0]!.batchId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(s.revision).toBe(1)
})

test('lô chạm cả sổ riêng và sổ chung: owner hoàn tác cả hai; thành viên thường chỉ đảo sổ riêng của mình, sổ chung vào skipped', async () => {
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  const cId = (await c.me.get()).user.id
  const batchId = crypto.randomUUID()
  const bookC = { spaceId, scope: 'bot' as const, botId: aBot, userId: cId }
  await sys.transaction(async (tx) => {
    await writeMemory(tx, master, { ...bookC, by: `user:${cId}`, batchId, source: 'forget', change: (items) => [...items, { id: 'lc01', text: 'Bảo thích trà nóng' }] })
    await writeMemory(tx, master, { spaceId, scope: 'shared', by: `user:${cId}`, batchId, source: 'forget', change: (items) => [...items, { id: 'lc02', text: 'Trà nóng cho khách' }] })
  })
  const r = await c.memory.undoBatch({ ...botDoc(), batchId })
  expect(r).toMatchObject({ undone: 1, skipped: 1 })
  expect(r.view.items.some((i) => i.id === 'lc01')).toBe(false)
  expect((await sys.transaction((tx) => readMemory(tx, master, { spaceId, scope: 'shared' }))).items.some((i) => i.id === 'lc02')).toBe(true)
  // Sổ chung vẫn chưa đánh dấu hoàn tác: owner đảo được.
  const r2 = await a.memory.undoBatch({ ...sharedDoc(), batchId })
  expect(r2.undone).toBe(1)
  expect(r2.view.items.some((i) => i.id === 'lc02')).toBe(false)
})

test('Đã quên: get trả forgotten; người sửa tay mục khớp thì dòng tự gỡ; unforget gỡ tay', async () => {
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  const where = { spaceId, scope: 'bot' as const, botId: aBot, userId: aId }
  await sys.transaction((tx) => writeMemory(tx, master, { ...where, by: `user:${aId}`, change: (items, f) => ({ items, forgotten: [...f, { id: 'qcf1', topic: 'cà phê sữa đá' }, { id: 'qtr1', topic: 'trà đá' }] }) }))
  const v = await a.memory.get(botDoc())
  expect(v.forgotten!.map((f) => [f.topic, f.by?.me, f.canEdit])).toEqual([['cà phê sữa đá', true, true], ['trà đá', true, true]])
  const v2 = await a.memory.update({ ...botDoc(), baseRevision: v.revision, items: [...v.items.map((i) => ({ id: i.id, text: i.text })), { text: 'Anh thích cà phê sữa đá' }] })
  expect(v2.forgotten!.map((f) => f.topic)).toEqual(['trà đá'])
  const v3 = await a.memory.unforget({ ...botDoc(), id: 'qtr1' })
  expect(v3.forgotten).toEqual([])
  await expect(a.memory.unforget({ ...botDoc(), id: 'qtr1' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('Cần xem: suggestions trả hai mục đầy đủ; overview đếm; drop xoá mục cũ; người không đủ quyền FORBIDDEN', async () => {
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  const v = await a.memory.update({ ...sharedDoc(), baseRevision: (await a.memory.get(sharedDoc())).revision, items: [{ text: 'Giờ mở cửa: 8h sáng' }, { text: 'Giờ mở cửa: 9h sáng (thay cho 8h)' }] })
  const [cu, moi] = v.items
  const [doc] = await sys.select().from(schema.memoryDocument).where(eq(schema.memoryDocument.scope, 'shared'))
  await sys.transaction((tx) => addSuggestion(tx, master, { documentId: doc!.id, keep: moi!.id, drop: [cu!.id], reason: 'Giờ mới thay 8h', issue: 'conflict' }))
  const list = await c.memory.suggestions(sharedDoc())
  expect(list).toEqual([expect.objectContaining({ keep: expect.objectContaining({ id: moi!.id, text: 'Giờ mở cửa: 9h sáng (thay cho 8h)' }), drop: [expect.objectContaining({ id: cu!.id })], reason: 'Giờ mới thay 8h', issue: 'conflict' })])
  expect((await a.memory.overview({})).find((r) => r.scope === 'shared' && r.id === spaceId)!.pending).toBe(1)
  await expect(c.memory.resolveSuggestion({ ...sharedDoc(), id: list[0]!.id, action: 'drop' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const after = await a.memory.resolveSuggestion({ ...sharedDoc(), id: list[0]!.id, action: 'drop' })
  expect(after.items.map((i) => i.id)).toEqual([moi!.id])
  expect(await a.memory.suggestions(sharedDoc())).toEqual([])
  expect((await sys.transaction((tx) => readMemory(tx, master, { spaceId, scope: 'shared' }))).items).toHaveLength(1)
})

test('F3: số pending ở overview khớp danh sách Cần xem: mục giữ bị xoá thì đề xuất đóng ngay; đề xuất cũ có mục đã mất đóng khi mở suggestions', async () => {
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  const pending = async () => (await a.memory.overview({})).find((r) => r.scope === 'shared' && r.id === spaceId)!.pending
  const cur = await a.memory.get(sharedDoc())
  const v = await a.memory.update({ ...sharedDoc(), baseRevision: cur.revision, items: [...cur.items.map((i) => ({ id: i.id, text: i.text })), { text: 'Kho đóng 17h' }, { text: 'Kho đóng lúc 17 giờ' }] })
  const [k1, k2] = v.items.slice(-2)
  const [doc] = await sys.select().from(schema.memoryDocument).where(eq(schema.memoryDocument.scope, 'shared'))
  await sys.transaction((tx) => addSuggestion(tx, master, { documentId: doc!.id, keep: k2!.id, drop: [k1!.id], reason: 'Trùng', issue: 'duplicate' }))
  expect([await pending(), (await a.memory.suggestions(sharedDoc())).length]).toEqual([1, 1])
  // Xoá mục giữ bằng sửa tay: đề xuất đóng ngay, chưa cần mở danh sách.
  const v2 = await a.memory.get(sharedDoc())
  await a.memory.update({ ...sharedDoc(), baseRevision: v2.revision, items: v2.items.filter((i) => i.id !== k2!.id).map((i) => ({ id: i.id, text: i.text })) })
  expect(await pending()).toBe(0)
  // Đề xuất cũ (ghi trước khi có bản sửa) trỏ tới mục không còn: mở danh sách thì đóng, số đếm khớp.
  await sys.transaction((tx) => addSuggestion(tx, master, { documentId: doc!.id, keep: 'zz01', drop: [k1!.id], reason: 'Trùng', issue: 'duplicate' }))
  expect(await pending()).toBe(1)
  expect(await a.memory.suggestions(sharedDoc())).toEqual([])
  expect(await pending()).toBe(0)
})

test('F7: quyền âm tính — member sửa hạn mục người khác, gỡ "Đã quên" người khác, Giữ cả hai không đủ quyền đều FORBIDDEN', async () => {
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  const cur = await a.memory.get(sharedDoc())
  const v = await a.memory.update({ ...sharedDoc(), baseRevision: cur.revision, items: [...cur.items.map((i) => ({ id: i.id, text: i.text })), { text: 'Họp giao ban thứ hai' }, { text: 'Họp giao ban sáng thứ hai' }] })
  const [h1, h2] = v.items.slice(-2)
  // Sửa hạn mục owner ghi.
  await expect(c.memory.update({ ...sharedDoc(), baseRevision: v.revision, items: v.items.map((i) => ({ id: i.id, text: i.text, ...(i.id === h1!.id ? { exp: plusDays(5) } : {}) })) })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  // Gỡ dòng "Đã quên" owner ghi.
  await sys.transaction((tx) => writeMemory(tx, master, { spaceId, scope: 'shared', by: `user:${aId}`, change: (items, f) => ({ items, forgotten: [...f, { id: 'qown', topic: 'lương thưởng' }] }) }))
  const g = await c.memory.get(sharedDoc())
  expect(g.forgotten!.find((f) => f.id === 'qown')!.canEdit).toBe(false)
  await expect(c.memory.unforget({ ...sharedDoc(), id: 'qown' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await a.memory.get(sharedDoc())).forgotten!.some((f) => f.id === 'qown')).toBe(true)
  // "Giữ cả hai" trên mục owner ghi.
  const [doc] = await sys.select().from(schema.memoryDocument).where(eq(schema.memoryDocument.scope, 'shared'))
  await sys.transaction((tx) => addSuggestion(tx, master, { documentId: doc!.id, keep: h2!.id, drop: [h1!.id], reason: 'Trùng', issue: 'duplicate' }))
  const s = (await c.memory.suggestions(sharedDoc())).find((x) => x.keep.id === h2!.id)!
  await expect(c.memory.resolveSuggestion({ ...sharedDoc(), id: s.id, action: 'keep_both' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await a.memory.suggestions(sharedDoc())).some((x) => x.id === s.id)).toBe(true)
})

test('F7: người ngoài space không gọi được changes/suggestions/undoBatch; undoBatch với lô của sổ riêng người khác là NOT_FOUND và không ghi gì', async () => {
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  await a.members.invite({ email: 'd@anphat.vn', role: 'member' })
  const d = rpcClient(api, await api.signUp('d@anphat.vn', 'Dũng'))
  const batches = await a.memory.changes(sharedDoc())
  const batchId = batches[0]!.batchId
  // Space không là thành viên: ẩn như không tồn tại.
  await expect(d.memory.changes(sharedDoc())).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(d.memory.suggestions(sharedDoc())).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(d.memory.undoBatch({ ...sharedDoc(), batchId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(d.memory.changes(botDoc())).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // c là thành viên space; lô thuộc ghi chú riêng của a với bot: RLS ẩn, NOT_FOUND, sổ của a không đổi.
  const mineA = { spaceId, scope: 'bot' as const, botId: aBot, userId: aId }
  const w = await sys.transaction((tx) => writeMemory(tx, master, { ...mineA, by: `user:${aId}`, change: (items) => [...items, { id: 'rie1', text: 'Việc riêng của Minh Anh' }] }))
  await c.memory.update({ ...botDoc(), baseRevision: (await c.memory.get(botDoc())).revision, items: [{ text: 'Ghi chú của Bảo' }] })
  await expect(c.memory.undoBatch({ ...botDoc(), batchId: w.batchId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const after = await sys.transaction((tx) => readMemory(tx, master, mineA))
  expect([after.revision, after.items.some((i) => i.id === 'rie1')]).toEqual([w.revision, true])
  const rows = await sys.select({ undoneAt: schema.memoryChange.undoneAt }).from(schema.memoryChange).where(eq(schema.memoryChange.batchId, w.batchId))
  expect(rows.every((r) => r.undoneAt === null)).toBe(true)
})
