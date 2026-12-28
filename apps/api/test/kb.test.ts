import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { claimSources, createOrgCollection, finishSource, schema } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, cookieA: string, cookieB: string, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, spaceId: string, botId: string
beforeAll(async () => {
  api = await startTestApi()
  cookieA = await api.signUp('a@anphat.vn', 'Minh Anh'); cookieB = await api.signUp('b@khac.vn', 'Khác')
  a = rpcClient(api, cookieA); b = rpcClient(api, cookieB)
  botId = (await a.bots.list({}))[0]!.id
  const [bot] = await api.deps.systemDb.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId))
  spaceId = bot!.spaceId
})
afterAll(async () => { await api?.close() })

const upload = (cookie: string, collectionId: string, name: string, body: string | Buffer, type: string) => {
  const fd = new FormData(); fd.set('collectionId', collectionId); fd.set('file', new File([typeof body === 'string' ? body : new Uint8Array(body)], name, { type }))
  return api.request('/api/kb/upload', { method: 'POST', headers: { cookie, origin: 'http://localhost:3100' }, body: fd })
}

test('tạo bộ, thêm ba loại nguồn, liệt kê; người công ty khác không thấy', async () => {
  const { id } = await a.kb.create({ spaceId, name: 'Sổ tay' })
  expect((await upload(cookieA, id, 'so-tay.txt', 'Nghỉ phép 12 ngày', 'text/plain')).status).toBe(201)
  await a.kb.addUrl({ collectionId: id, url: 'https://anphat.vn/huong-dan' })
  await a.kb.addNote({ collectionId: id, title: 'FAQ', body: '## Hỏi\nĐáp' })
  expect((await a.kb.sources({ collectionId: id })).map((s) => s.kind)).toEqual(['file', 'url', 'note'])
  expect((await a.kb.list({ spaceId })).map((c) => c.name)).toEqual(['Sổ tay'])
  await expect(b.kb.sources({ collectionId: id })).resolves.toEqual([])
  expect((await upload(cookieB, id, 'x.txt', 'x', 'text/plain')).status).toBe(404)
})

test('tải lên: chặn loại tệp lạ và tệp quá 10 MB; tải gốc trả đúng bytes với nosniff', async () => {
  const { id } = await a.kb.create({ spaceId, name: 'Tệp' })
  expect((await upload(cookieA, id, 'a.exe', 'MZ', 'application/octet-stream')).status).toBe(415)
  expect((await upload(cookieA, id, 'lon.txt', Buffer.alloc(10 * 1024 * 1024 + 1), 'text/plain')).status).toBe(413)
  const r = await upload(cookieA, id, 'a.md', '# Tiêu đề', 'text/markdown')
  const { id: sid } = await r.json() as { id: string }
  const g = await api.request(`/api/kb/sources/${sid}/file`, { headers: { cookie: cookieA } })
  expect(g.status).toBe(200)
  expect(g.headers.get('x-content-type-options')).toBe('nosniff')
  expect(g.headers.get('content-disposition')).toMatch(/^attachment/)
  expect(await g.text()).toBe('# Tiêu đề')
  // Người công ty khác không tải được tệp gốc.
  expect((await api.request(`/api/kb/sources/${sid}/file`, { headers: { cookie: cookieB } })).status).toBe(404)
})

test('thay tệp: nguồn về hàng chờ, nội dung mới tải về được', async () => {
  const { id } = await a.kb.create({ spaceId, name: 'Thay' })
  const { id: sid } = await (await upload(cookieA, id, 'cu.txt', 'cũ', 'text/plain')).json() as { id: string }
  const fd = new FormData(); fd.set('sourceId', sid); fd.set('file', new File(['mới'], 'moi.txt', { type: 'text/plain' }))
  expect((await api.request('/api/kb/replace', { method: 'POST', headers: { cookie: cookieA, origin: 'http://localhost:3100' }, body: fd })).status).toBe(200)
  expect(await (await api.request(`/api/kb/sources/${sid}/file`, { headers: { cookie: cookieA } })).text()).toBe('mới')
  const fd2 = new FormData(); fd2.set('sourceId', sid); fd2.set('file', new File(['x'], 'x.txt', { type: 'text/plain' }))
  expect((await api.request('/api/kb/replace', { method: 'POST', headers: { cookie: cookieB, origin: 'http://localhost:3100' }, body: fd2 })).status).toBe(404)
  await a.kb.archive({ id })
})

test('tên bộ trùng báo CONFLICT; URL lạ báo BAD_REQUEST', async () => {
  await expect(a.kb.create({ spaceId, name: 'sổ tay' })).rejects.toMatchObject({ code: 'CONFLICT' })
  const k = (await a.kb.list({ spaceId })).find((c) => c.name === 'Sổ tay')
  await expect(a.kb.addUrl({ collectionId: k!.id, url: 'ftp://x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('soạn tay: đọc, sửa; đổi tên, thử lại, xoá nguồn; xem đoạn của nguồn', async () => {
  const k = (await a.kb.list({ spaceId })).find((c) => c.name === 'Sổ tay')!
  const { id } = await a.kb.addNote({ collectionId: k.id, title: 'Giờ làm', body: 'Từ 8 giờ' })
  expect(await a.kb.note({ id })).toEqual({ title: 'Giờ làm', body: 'Từ 8 giờ' })
  await a.kb.updateNote({ id, body: 'Từ 8 giờ 30' })
  expect((await a.kb.note({ id })).body).toBe('Từ 8 giờ 30')
  await a.kb.renameSource({ id, title: 'Giờ làm việc' })
  await a.kb.retrySource({ id })
  expect(await a.kb.chunks({ sourceId: id })).toEqual({ total: 0, items: [] })
  await a.kb.deleteSource({ id })
  await expect(a.kb.note({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(b.kb.deleteSource({ id: (await a.kb.sources({ collectionId: k.id }))[0]!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('status: chưa chọn embedding; người tạo công ty là quản trị', async () => {
  expect(await a.kb.status({})).toEqual({ embedding: false, isAdmin: true })
})

test('gán bot và bật chỉ theo tài liệu; bật khi chưa có bộ thì báo; runtime được báo botUpdated', async () => {
  await expect(a.bots.kb.set({ botId, docsOnly: true })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  const k = (await a.kb.list({ spaceId })).find((c) => c.name === 'Sổ tay')!
  const r = await a.bots.kb.set({ botId, collectionIds: [k.id], docsOnly: true })
  expect(r).toMatchObject({ collectionIds: [k.id], docsOnly: true, docsOnlyOff: false })
  expect(await a.bots.kb.get({ botId })).toEqual({ collectionIds: [k.id], docsOnly: true, required: [] })
  expect(runtimeCalls(api).some((c) => c[0] === 'botUpdated' && c[1] === botId)).toBe(true)
  expect((await a.kb.list({ spaceId })).find((c) => c.id === k.id)!.bots.map((x) => x.id)).toEqual([botId])
  const off = await a.bots.kb.set({ botId, collectionIds: [] })
  expect(off).toMatchObject({ docsOnly: false, docsOnlyOff: true })
  await expect(b.bots.kb.get({ botId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(b.bots.kb.set({ botId, collectionIds: [] })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('lưu trữ bộ: người tạo được; chunk của bộ khác công ty trả NOT_FOUND; trySearch gọi runtime với bộ thấy được', async () => {
  const { id } = await a.kb.create({ spaceId, name: 'Tạm' })
  await a.kb.archive({ id })
  expect((await a.kb.list({ spaceId })).some((c) => c.id === id)).toBe(false)
  await expect(b.kb.chunk({ chunkId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await a.kb.trySearch({ spaceId, query: 'nghỉ phép' })
  const call = runtimeCalls(api).find((c) => c[0] === 'kbSearch')
  expect(call).toBeTruthy()
  expect((call![1] as { collectionIds: string[] }).collectionIds.length).toBeGreaterThan(0)
  expect((call![1] as { collectionIds: string[] }).collectionIds).not.toContain(id)
  // Thử tìm gọi embedding có tính tiền: runtime ghi sổ dùng cho người thử, trong space đang xem.
  expect(call![1]).toMatchObject({ userId: (await a.me.get()).user.id, spaceId })
  await expect(b.kb.trySearch({ spaceId, query: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('bộ công ty: quản trị thêm nguồn (ghi nhật ký org.kb_source); thành viên thường chỉ xem', async () => {
  const [m] = await api.deps.systemDb.select().from(schema.member).innerJoin(schema.user, eq(schema.user.id, schema.member.userId)).where(eq(schema.user.email, 'a@anphat.vn'))
  const orgId = m!.member.organizationId, userId = m!.member.userId
  const { id } = await createOrgCollection(api.deps.systemDb, { orgId, name: 'Quy chế công ty', orgScope: { all: true, spaceIds: [], departmentIds: [] }, createdBy: userId })
  const row = (await a.kb.list({ spaceId })).find((c) => c.id === id)!
  expect(row).toMatchObject({ scope: 'org', canEdit: true, canArchive: false })
  const { id: nid } = await a.kb.addNote({ collectionId: id, title: 'Giờ làm', body: 'Từ 8 giờ' })
  expect((await upload(cookieA, id, 'quy-che.txt', 'Điều 1', 'text/plain')).status).toBe(201)
  const audits = await api.deps.systemDb.select().from(schema.auditEvent).where(and(eq(schema.auditEvent.action, 'org.kb_source'), eq(schema.auditEvent.targetId, id)))
  expect(audits).toHaveLength(2)
  await expect(a.kb.update({ id, name: 'Đổi' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(a.kb.archive({ id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await api.deps.systemDb.update(schema.member).set({ role: 'member' }).where(eq(schema.member.userId, userId))
  try {
    expect((await a.kb.list({ spaceId })).find((c) => c.id === id)).toMatchObject({ canEdit: false })
    await expect(a.kb.addNote({ collectionId: id, title: 'x', body: 'y' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(a.kb.deleteSource({ id: nid })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await upload(cookieA, id, 'x.txt', 'x', 'text/plain')).status).toBe(403)
    expect(await a.kb.note({ id: nid })).toEqual({ title: 'Giờ làm', body: 'Từ 8 giờ' })
  } finally {
    await api.deps.systemDb.update(schema.member).set({ role: 'owner' }).where(eq(schema.member.userId, userId))
  }
})

test('thành viên space không phải chủ bot, không phải người tạo bộ hay quản trị space: không xem, không gán, không lưu trữ', async () => {
  const shared = (await a.spaces.create({ name: 'Phòng Nhân sự' })).id
  const sharedBot = (await a.bots.create({ spaceId: shared, name: 'Nhân Sự', mascot: 'lam' })).id
  const { id } = await a.kb.create({ spaceId: shared, name: 'Nội quy' })
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  const c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  const me = await c.me.get()
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId: shared, userId: me.user.id, orgId: me.org.id, role: 'member' })
  expect((await c.kb.list({ spaceId: shared })).find((k) => k.id === id)).toMatchObject({ canEdit: true, canArchive: false })
  await expect(c.bots.kb.get({ botId: sharedBot })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.bots.kb.set({ botId: sharedBot, collectionIds: [id] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.kb.archive({ id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await a.bots.kb.get({ botId: sharedBot })).toEqual({ collectionIds: [], docsOnly: false, required: [] })
})

test('tải lên: thân quá cỡ bị chặn 413 trước khi đọc form; POST từ trang khác bị 403; thay nguồn không phải tệp báo 400', async () => {
  const k = (await a.kb.list({ spaceId })).find((c) => c.name === 'Sổ tay')!
  const big = new FormData(); big.set('collectionId', k.id); big.set('file', new File([new Uint8Array(11 * 1024 * 1024)], 'lon.bin', { type: 'application/octet-stream' }))
  const r = await api.request('/api/kb/upload', { method: 'POST', headers: { cookie: cookieA }, body: big })
  expect(r.status).toBe(413)
  expect(await r.json()).toEqual({ message: 'Tệp vượt 10 MB' })
  const fd = new FormData(); fd.set('collectionId', k.id); fd.set('file', new File(['x'], 'x.txt', { type: 'text/plain' }))
  expect((await api.request('/api/kb/upload', { method: 'POST', headers: { cookie: cookieA, 'sec-fetch-site': 'cross-site' }, body: fd })).status).toBe(403)
  expect((await api.request('/api/kb/upload', { method: 'POST', headers: { cookie: cookieA, 'sec-fetch-site': 'same-origin' }, body: fd })).status).toBe(201)
  const note = (await a.kb.sources({ collectionId: k.id })).find((s) => s.kind === 'note')!
  const rp = new FormData(); rp.set('sourceId', note.id); rp.set('file', new File(['x'], 'x.txt', { type: 'text/plain' }))
  expect((await api.request('/api/kb/replace', { method: 'POST', headers: { cookie: cookieA, 'sec-fetch-site': 'same-site' }, body: rp })).status).toBe(403)
  const r2 = await api.request('/api/kb/replace', { method: 'POST', headers: { cookie: cookieA }, body: rp })
  expect(r2.status).toBe(400)
  expect(await r2.json()).toEqual({ message: 'Chỉ thay được nguồn là tệp' })
})

test('bộ công ty theo phòng ban: quản trị ngoài phạm vi vẫn xem nguồn, thêm, đọc đoạn, tải gốc; thành viên ngoài phạm vi không thấy', async () => {
  const [m] = await api.deps.systemDb.select().from(schema.member).innerJoin(schema.user, eq(schema.user.id, schema.member.userId)).where(eq(schema.user.email, 'a@anphat.vn'))
  const orgId = m!.member.organizationId, userId = m!.member.userId
  const [dept] = await api.deps.systemDb.insert(schema.department).values({ orgId, name: 'Kỹ thuật ngoài phạm vi' }).returning({ id: schema.department.id })
  const { id } = await createOrgCollection(api.deps.systemDb, { orgId, name: 'Bảo mật kỹ thuật', orgScope: { all: false, spaceIds: [], departmentIds: [dept!.id] }, createdBy: userId })
  // Chủ công ty không thuộc phòng ban nên RLS không cho thấy bộ, nhưng là quản trị.
  expect((await a.kb.list({ spaceId })).some((c) => c.id === id)).toBe(false)
  const { id: nid } = await a.kb.addNote({ collectionId: id, title: 'Mật khẩu', body: 'Đổi 90 ngày một lần' })
  const up = await upload(cookieA, id, 'bao-mat.txt', 'Điều 1', 'text/plain')
  expect(up.status).toBe(201)
  const { id: fid } = await up.json() as { id: string }
  expect((await a.kb.sources({ collectionId: id })).map((s) => s.id).sort()).toEqual([nid, fid].sort())
  expect(await a.kb.note({ id: nid })).toEqual({ title: 'Mật khẩu', body: 'Đổi 90 ngày một lần' })
  const g = await api.request(`/api/kb/sources/${fid}/file`, { headers: { cookie: cookieA } })
  expect(g.status).toBe(200)
  expect(await g.text()).toBe('Điều 1')
  const claimed = (await claimSources(api.deps.systemDb, { limit: 100, leaseMs: 60_000 })).find((x) => x.id === fid)!
  expect(claimed).toBeTruthy()
  expect(await finishSource(api.deps.systemDb, api.deps.env.masterKey, { source: claimed, contentHash: 'h1', chunks: [{ text: 'Điều 1', indexText: 'Điều 1', loc: { heading: 'Điều 1' }, embedding: null }], embedModel: null })).toBe(true)
  const ch = await a.kb.chunks({ sourceId: fid })
  expect(ch.total).toBe(1)
  expect(ch.items[0]!.text).toBe('Điều 1')
  expect((await a.kb.chunk({ chunkId: ch.items[0]!.id })).text).toBe('Điều 1')

  await a.members.invite({ email: 'd@anphat.vn', role: 'member' })
  const dc = await api.signUp('d@anphat.vn', 'Dũng')
  const d = rpcClient(api, dc)
  await expect(d.kb.sources({ collectionId: id })).resolves.toEqual([])
  await expect(d.kb.note({ id: nid })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(d.kb.chunks({ sourceId: fid })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(d.kb.chunk({ chunkId: ch.items[0]!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(d.kb.addNote({ collectionId: id, title: 'x', body: 'y' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await api.request(`/api/kb/sources/${fid}/file`, { headers: { cookie: dc } })).status).toBe(404)
  expect((await upload(dc, id, 'x.txt', 'x', 'text/plain')).status).toBe(404)

  // Bộ công ty đã lưu trữ (chờ xoá hẳn sau 30 ngày): quản trị cũng không đọc, không tải gốc được nữa.
  await a.admin.kb.archive({ id })
  expect(await a.kb.sources({ collectionId: id })).toEqual([])
  await expect(a.kb.note({ id: nid })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.kb.chunks({ sourceId: fid })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.kb.chunk({ chunkId: ch.items[0]!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await api.request(`/api/kb/sources/${fid}/file`, { headers: { cookie: cookieA } })).status).toBe(404)
})
