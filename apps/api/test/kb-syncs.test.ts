import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createOrgCollection, schema } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>
let spaceId: string, orgId: string, aId: string, cId: string, kid: string
beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh')); b = rpcClient(api, await api.signUp('b@khac.vn', 'Khác'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kho' })).id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  cId = (await c.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: cId, orgId, role: 'member' })
  kid = (await a.kb.create({ spaceId, name: 'Tri thức' })).id
})
afterAll(async () => { await api?.close() })

const sys = () => api.deps.systemDb
async function seedDrive(userId: string, status: 'ok' | 'needs_reauth' = 'ok') {
  let [k] = await sys().select({ id: schema.connector.id }).from(schema.connector).where(and(eq(schema.connector.orgId, orgId), eq(schema.connector.kind, 'google_drive')))
  if (!k) [k] = await sys().insert(schema.connector).values({ orgId, kind: 'google_drive', label: 'Google Drive', createdBy: aId }).returning({ id: schema.connector.id })
  const [conn] = await sys().insert(schema.connection).values({ orgId, connectorId: k!.id, userId, accountLabel: `${userId}@gmail.com`, status }).returning({ id: schema.connection.id })
  return { connectorId: k!.id, connectionId: conn!.id }
}

test('tạo đồng bộ website, danh sách có chữ lịch; token không bao giờ trả về', async () => {
  const { id } = await a.kb.syncs.create({ collectionId: kid, kind: 'website', link: 'https://anphat.vn/ho-tro', config: { mode: 'prefix' }, schedule: { every: 'day', at: '07:00' } })
  const [s] = await a.kb.syncs.list({ collectionId: kid })
  expect(s).toMatchObject({ id, kind: 'website', title: 'anphat.vn/ho-tro', scheduleText: 'Mỗi ngày lúc 07:00', canEdit: true, hasSecret: false })
  expect(runtimeCalls(api)).toContainEqual(['kbSyncProbe', expect.objectContaining({ kind: 'website', link: 'https://anphat.vn/ho-tro' })])
  expect(s!.config).toMatchObject({ mode: 'prefix', maxPages: 100 })
})

test('GitHub có token: hasSecret, phản hồi và nhật ký không chứa token; sửa/xoá token', async () => {
  // Runtime thật trả cấu hình đã chuẩn hoá theo loại; noop chỉ trả dạng website.
  const orig = api.deps.runtime.kbSyncProbe
  api.deps.runtime.kbSyncProbe = async (p) => { await orig(p); return { ok: true, title: 'o/r', count: 3, skipped: 0, failed: 0, config: { owner: 'o', repo: 'r', branch: 'main', path: '', exts: ['md'] } } }
  try { await githubCase() } finally { api.deps.runtime.kbSyncProbe = orig }
})
async function githubCase() {
  const { id } = await a.kb.syncs.create({ collectionId: kid, kind: 'github', link: 'https://github.com/o/r', schedule: { every: '6h' }, token: 'github_pat_SECRET' })
  const list = await a.kb.syncs.list({ collectionId: kid })
  expect(JSON.stringify(list)).not.toContain('github_pat_SECRET')
  expect(list.find((x) => x.id === id)!.hasSecret).toBe(true)
  expect(JSON.stringify(await a.kb.syncs.runs({ id }))).not.toContain('github_pat_SECRET')
  await a.kb.syncs.update({ id, clearToken: true })
  expect((await a.kb.syncs.list({ collectionId: kid })).find((x) => x.id === id)!.hasSecret).toBe(false)
  await a.kb.syncs.update({ id, token: 'github_pat_NEW', title: 'Repo o/r', schedule: { every: 'hour' } })
  expect((await a.kb.syncs.list({ collectionId: kid })).find((x) => x.id === id)).toMatchObject({ hasSecret: true, title: 'Repo o/r', scheduleText: 'Mỗi giờ' })
  // Sửa config dò lại, truyền token đã lưu cho runtime.
  await a.kb.syncs.update({ id, config: { branch: 'main' } })
  const last = runtimeCalls(api).filter((x) => x[0] === 'kbSyncProbe').at(-1)![1]
  expect(last).toMatchObject({ kind: 'github', link: 'https://github.com/o/r', token: 'github_pat_NEW' })
  await a.kb.syncs.delete({ id })
}

test('queued: true ngay sau khi tạo, false khi tạm dừng', async () => {
  const { id } = await a.kb.syncs.create({ collectionId: kid, kind: 'website', link: 'https://anphat.vn/cho', schedule: { every: 'day', at: '07:00' } })
  const get = async () => (await a.kb.syncs.list({ collectionId: kid })).find((x) => x.id === id)!
  expect(await get()).toMatchObject({ queued: true, running: false })
  await a.kb.syncs.pause({ id, paused: true })
  expect(await get()).toMatchObject({ queued: false, paused: true })
})

test('lịch sai thì BAD_REQUEST, không dò runtime', async () => {
  const n = runtimeCalls(api).length
  await expect(a.kb.syncs.create({ collectionId: kid, kind: 'website', link: 'https://x.vn', schedule: { every: 'day' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(runtimeCalls(api).length).toBe(n)
})

test('probe lỗi thì BAD_REQUEST với câu của runtime; probe RPC trả ok:false', async () => {
  const orig = api.deps.runtime.kbSyncProbe
  api.deps.runtime.kbSyncProbe = async () => ({ ok: false, message: 'Không tìm thấy repo hoặc nhánh' })
  try {
    await expect(a.kb.syncs.create({ collectionId: kid, kind: 'github', link: 'https://github.com/o/none', schedule: { every: 'day', at: '01:00' } }))
      .rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Không tìm thấy repo hoặc nhánh' })
    expect(await a.kb.syncs.probe({ collectionId: kid, kind: 'github', link: 'https://github.com/o/none' })).toEqual({ ok: false, message: 'Không tìm thấy repo hoặc nhánh' })
  } finally { api.deps.runtime.kbSyncProbe = orig }
  expect(await a.kb.syncs.probe({ collectionId: kid, kind: 'website', link: 'https://anphat.vn/ho-tro' })).toEqual({ ok: true, title: 'anphat.vn/ho-tro', count: 2, skipped: 0, failed: 0 })
})

test('thành viên chạy được nhưng không sửa, xoá được đồng bộ của người khác', async () => {
  const { id } = await a.kb.syncs.create({ collectionId: kid, kind: 'website', link: 'https://anphat.vn/khac', schedule: { every: 'week', at: '08:30', weekday: 1 } })
  await c.kb.syncs.runNow({ id }).catch((e) => expect(e).toMatchObject({ code: 'CONFLICT' }))
  await c.kb.syncs.pause({ id, paused: true })
  await expect(c.kb.syncs.delete({ id })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Chỉ người tạo đồng bộ hoặc chủ space được sửa, xoá.' })
  await expect(c.kb.syncs.update({ id, schedule: { every: 'hour' } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await c.kb.syncs.list({ collectionId: kid })).find((x) => x.id === id)).toMatchObject({ canEdit: false, canRun: true, paused: true, scheduleText: 'Mỗi tuần, thứ Hai lúc 08:30' })
  expect((await a.kb.syncs.list({ collectionId: kid })).find((x) => x.id === id)).toMatchObject({ canEdit: true })
})

test('nguồn con chỉ đọc qua API; xoá giữ nguồn con thì nguồn còn, sync_id null', async () => {
  const { id } = await a.kb.syncs.create({ collectionId: kid, kind: 'website', link: 'https://anphat.vn/con', schedule: { every: 'hour' } })
  const [src] = await sys().insert(schema.kbSource).values({ orgId, collectionId: kid, spaceId, kind: 'note', title: 'Trang con', body: 'x', status: 'ready', addedBy: aId, syncId: id, externalId: 'p1', externalUrl: 'https://anphat.vn/con/1' }).returning({ id: schema.kbSource.id })
  const listed = (await a.kb.sources({ collectionId: kid })).find((s) => s.id === src!.id)!
  expect(listed).toMatchObject({ syncId: id, externalUrl: 'https://anphat.vn/con/1' })
  await expect(a.kb.renameSource({ id: src!.id, title: 'Đổi' })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Nguồn đồng bộ, sửa ở nơi gốc' })
  await expect(a.kb.deleteSource({ id: src!.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await a.kb.syncs.delete({ id, keepSources: true })
  const [after] = await sys().select({ syncId: schema.kbSource.syncId }).from(schema.kbSource).where(eq(schema.kbSource.id, src!.id))
  expect(after).toEqual({ syncId: null })
})

test('người khác công ty không thấy', async () => {
  await expect(b.kb.syncs.list({ collectionId: kid })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const [s] = await a.kb.syncs.list({ collectionId: kid })
  await expect(b.kb.syncs.pause({ id: s!.id, paused: true })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(b.kb.syncs.runs({ id: s!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('Drive chưa nối thì PRECONDITION_FAILED; đã nối thì tạo được, takeOver đổi người tạo', async () => {
  expect(await a.kb.syncs.driveStatus({})).toMatchObject({ connectorId: null, connection: null })
  await expect(a.kb.syncs.create({ collectionId: kid, kind: 'drive', link: 'https://drive.google.com/drive/folders/F1', schedule: { every: 'day', at: '06:00' } }))
    .rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Nối Google Drive trước.' })
  const da = await seedDrive(aId)
  expect(await a.kb.syncs.driveStatus({})).toMatchObject({ connectorId: da.connectorId, connection: { id: da.connectionId, status: 'ok' } })
  const { id } = await a.kb.syncs.create({ collectionId: kid, kind: 'drive', link: 'https://drive.google.com/drive/folders/F1', schedule: { every: 'day', at: '06:00' } })
  expect(runtimeCalls(api)).toContainEqual(['kbSyncProbe', expect.objectContaining({ kind: 'drive', connectionId: da.connectionId })])
  const row = async () => (await sys().select({ connectionId: schema.kbSync.connectionId, createdBy: schema.kbSync.createdBy, runRequestedAt: schema.kbSync.runRequestedAt }).from(schema.kbSync).where(eq(schema.kbSync.id, id)))[0]!
  expect(await row()).toMatchObject({ connectionId: da.connectionId, createdBy: aId })
  expect((await c.kb.syncs.list({ collectionId: kid })).find((x) => x.id === id)!.canTakeOver).toBe(false)
  await expect(c.kb.syncs.takeOver({ id })).rejects.toMatchObject({ code: 'CONFLICT' })
  await sys().update(schema.kbSync).set({ lastStatus: 'needs_reauth', lastRunAt: new Date(Date.now() - 3_600_000), runRequestedAt: null }).where(eq(schema.kbSync.id, id))
  expect((await c.kb.syncs.list({ collectionId: kid })).find((x) => x.id === id)).toMatchObject({ canTakeOver: true, canEdit: false })
  await expect(c.kb.syncs.takeOver({ id })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
  const dc = await seedDrive(cId)
  await c.kb.syncs.takeOver({ id })
  expect(await row()).toMatchObject({ connectionId: dc.connectionId, createdBy: cId })
  expect((await row()).runRequestedAt).not.toBeNull()
})

test('bộ công ty: chỉ admin tạo; nhân viên chỉ đọc; có nhật ký org.kb_sync không chứa token', async () => {
  const { id: oid } = await createOrgCollection(sys(), { orgId, name: 'Quy chế', orgScope: { all: true, spaceIds: [], departmentIds: [] }, createdBy: aId })
  const { id } = await a.kb.syncs.create({ collectionId: oid, kind: 'github', link: 'https://github.com/o/quy-che', schedule: { every: 'day', at: '02:00' }, token: 'github_pat_ORG' })
  expect(await a.kb.syncs.list({ collectionId: oid })).toHaveLength(1)
  const audits = await sys().select().from(schema.auditEvent).where(and(eq(schema.auditEvent.action, 'org.kb_sync'), eq(schema.auditEvent.targetId, oid)))
  expect(audits).toHaveLength(1)
  expect(JSON.stringify(audits)).not.toContain('github_pat_ORG')
  await expect(c.kb.syncs.create({ collectionId: oid, kind: 'website', link: 'https://x.vn', schedule: { every: 'hour' } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const seen = await c.kb.syncs.list({ collectionId: oid })
  expect(seen).toHaveLength(1)
  expect(seen[0]).toMatchObject({ canEdit: false, canRun: false })
  await expect(c.kb.syncs.runNow({ id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(b.kb.syncs.list({ collectionId: oid })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await a.kb.syncs.delete({ id })
})

test('takeOver thành công ngay cả khi vừa tạo (đã có yêu cầu chạy)', async () => {
  const { id } = await a.kb.syncs.create({ collectionId: kid, kind: 'drive', link: 'https://drive.google.com/drive/folders/F2', schedule: { every: 'hour' } })
  const dc = (await sys().select({ id: schema.connection.id }).from(schema.connection).where(eq(schema.connection.userId, cId)))[0]!
  await sys().update(schema.kbSync).set({ lastStatus: 'needs_reauth' }).where(eq(schema.kbSync.id, id))
  const before = (await sys().select({ r: schema.kbSync.runRequestedAt }).from(schema.kbSync).where(eq(schema.kbSync.id, id)))[0]!
  expect(before.r).not.toBeNull()
  await c.kb.syncs.takeOver({ id })
  expect((await sys().select({ conn: schema.kbSync.connectionId, by: schema.kbSync.createdBy }).from(schema.kbSync).where(eq(schema.kbSync.id, id)))[0]).toEqual({ conn: dc.id, by: cId })
})

test('chỉ đồng bộ GitHub dùng token', async () => {
  await expect(a.kb.syncs.create({ collectionId: kid, kind: 'website', link: 'https://x.vn', schedule: { every: 'hour' }, token: 't' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Chỉ đồng bộ GitHub dùng token.' })
  const { id } = await a.kb.syncs.create({ collectionId: kid, kind: 'website', link: 'https://x.vn/a', schedule: { every: 'hour' } })
  await expect(a.kb.syncs.update({ id, token: 't' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('đổi nơi lấy (link/config) của Drive/GitHub chỉ người tạo; website thì ai sửa được cũng đổi được', async () => {
  const orig = api.deps.runtime.kbSyncProbe
  api.deps.runtime.kbSyncProbe = async (p) => { await orig(p); return { ok: true, title: 'o/r', count: 1, skipped: 0, failed: 0, config: { owner: 'o', repo: 'r', branch: 'main', path: '', exts: ['md'] } } }
  try {
    const { id } = await c.kb.syncs.create({ collectionId: kid, kind: 'github', link: 'https://github.com/o/r', schedule: { every: 'day', at: '01:00' } })
    const msg = 'Chỉ người tạo đổi được nơi lấy của đồng bộ này. Muốn đổi, hãy tạo đồng bộ mới.'
    await expect(a.kb.syncs.update({ id, link: 'https://github.com/o/khac' })).rejects.toMatchObject({ code: 'FORBIDDEN', message: msg })
    await expect(a.kb.syncs.update({ id, config: { branch: 'dev' } })).rejects.toMatchObject({ code: 'FORBIDDEN', message: msg })
    await a.kb.syncs.update({ id, title: 'Đổi tên' })
    await c.kb.syncs.update({ id, config: { branch: 'main' } })
    await c.kb.syncs.delete({ id })
  } finally { api.deps.runtime.kbSyncProbe = orig }
  const { id: wid } = await c.kb.syncs.create({ collectionId: kid, kind: 'website', link: 'https://anphat.vn/c-site', schedule: { every: 'day', at: '01:00' } })
  await a.kb.syncs.update({ id: wid, link: 'https://anphat.vn/c-site-moi' })
  await a.kb.syncs.delete({ id: wid })
  // Drive: người khác (chủ space) không đổi được link của đồng bộ Drive do người tạo khác lập.
  await seedDrive(cId).catch(() => {}) // đã có từ ca trước thì thôi
  const { id: did } = await c.kb.syncs.create({ collectionId: kid, kind: 'drive', link: 'https://drive.google.com/drive/folders/FX', schedule: { every: 'hour' } })
  await expect(a.kb.syncs.update({ id: did, link: 'https://drive.google.com/drive/folders/FY' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await a.kb.syncs.update({ id: did, schedule: { every: '6h' } })
  await c.kb.syncs.delete({ id: did })
})
