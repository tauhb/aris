import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { makeTarGz, startFakeApi, startFakeGithubApi, type FakeApi, type FakeGithubApi } from '@aris/testkit'
import { readSkill, schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', SHA_HD = 'd4e5f60718293a4b5c6d7e8f9012345678901abc'
let api: TestApi, gh: FakeGithubApi, fake: FakeApi
let minh: ReturnType<typeof rpcClient>, lan: ReturnType<typeof rpcClient>, thao: ReturnType<typeof rpcClient>
let d1: string
const skill = (n: string) => `---\nname: ${n}\ndescription: ${n}\n---\nThân ${n}.\n`
const all = { all: true, spaceIds: [], departmentIds: [] }

beforeAll(async () => {
  gh = await startFakeGithubApi(); fake = await startFakeApi()
  gh.repo({ owner: 'an-phat', repo: 'ban-hang-b2b', refs: { main: SHA }, tarballs: { [SHA]: makeTarGz([
    { path: 'top/.claude-plugin/plugin.json', text: JSON.stringify({ name: 'ban-hang-b2b', version: '1.2.0' }) },
    { path: 'top/skills/lap-bao-gia-b2b/SKILL.md', text: skill('lap-bao-gia-b2b') },
  ]) } })
  gh.repo({ owner: 'an-phat', repo: 'hoa-don', refs: { main: SHA_HD }, tarballs: { [SHA_HD]: makeTarGz([
    { path: 'top/.claude-plugin/plugin.json', text: JSON.stringify({ name: 'hoa-don-dien-tu', version: '0.3.0' }) },
    { path: 'top/skills/xuat-hoa-don/SKILL.md', text: skill('xuat-hoa-don') },
  ]) } })
  fake.reply((c) => (c.path === '/openapi.json' ? { status: 200, body: JSON.stringify({ openapi: '3.0.0', info: { title: 'ERP An Phát' }, servers: [{ url: 'https://erp.anphat.test' }], paths: { '/invoices': { get: { operationId: 'listInvoices' } } } }) } : undefined))
  api = await startTestApi({ env: { ARIS_GITHUB_API_URL: gh.url, ARIS_GITHUB_CODELOAD_URL: gh.url } })
  api.deps.env.sourceTesting = { alwaysBlocked: () => false, lookup: async () => ['127.0.0.1'] }
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  await minh.members.invite({ email: 'thao@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  thao = rpcClient(api, await api.signUp('thao@anphat.vn', 'Thảo'))
  d1 = (await minh.admin.departments.create({ name: 'Kế toán' })).id
  await minh.admin.members.setDepartments({ userId: (await lan.me.get()).user.id, departmentIds: [d1] })
  await minh.admin.orgPolicy.set({ internalAllow: ['127.0.0.1'] })
})
afterAll(async () => { await gh?.close(); await fake?.close(); await api?.close() })

const actions = async () => (await api.deps.systemDb.select().from(schema.auditEvent)).map((a) => a.action)

test('nhân sự không vào được API quản trị Plugin và API', async () => {
  await expect(lan.admin.pluginsApi.list({})).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(lan.admin.orgPolicy.set({ memberInstall: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('cài plugin cho công ty theo phòng ban: skill công ty có phạm vi, nhật ký cùng giao dịch; người ngoài phạm vi không thấy', async () => {
  const p = await minh.admin.pluginsApi.preview({ url: 'https://github.com/an-phat/hoa-don' })
  expect(p).toMatchObject({ kind: 'plugin', name: 'hoa-don-dien-tu', commitSha: SHA_HD })
  const { id } = await minh.admin.pluginsApi.install({ url: 'https://github.com/an-phat/hoa-don', commitSha: SHA_HD, scope: { all: false, spaceIds: [], departmentIds: [d1] } })
  expect(await actions()).toContain('plugin.install')
  const [s] = await api.deps.systemDb.select().from(schema.skill).where(eq(schema.skill.installId, id))
  expect(s).toMatchObject({ ownerKind: 'org', name: 'xuat-hoa-don', source: 'plugin' })
  expect((await lan.plugins.list({})).map((x) => [x.name, x.company, x.mine])).toContainEqual(['hoa-don-dien-tu', true, false])
  expect((await thao.plugins.list({})).some((x) => x.id === id)).toBe(false)
  expect((await minh.admin.pluginsApi.list({})).items).toContainEqual(expect.objectContaining({ kind: 'plugin', id, name: 'hoa-don-dien-tu', detail: `0.3.0 · ${SHA_HD.slice(0, 7)}`, scopeText: 'Phòng Kế toán' }))
  await expect(lan.plugins.uninstall({ id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('đề xuất plugin cá nhân: chờ duyệt, từ chối có lý do (người đề xuất thấy), đề xuất lại rồi duyệt; skill mã hoá lại đọc được; đồ thành của công ty', async () => {
  const { id } = await lan.plugins.install({ url: 'https://github.com/an-phat/ban-hang-b2b', commitSha: SHA })
  await lan.promotions.propose({ targetKind: 'plugin', targetId: id })
  await expect(lan.promotions.propose({ targetKind: 'plugin', targetId: id })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Đồ này đang chờ duyệt' })
  const [req] = await minh.admin.installRequests.list({})
  expect(req).toMatchObject({ targetKind: 'plugin', targetId: id, name: 'ban-hang-b2b', kindLabel: 'Plugin', requesterName: 'Lan', skills: 1, mcp: 0 })
  await minh.admin.installRequests.reject({ requestId: req!.requestId, reason: 'Trùng bộ có sẵn' })
  expect((await lan.plugins.get({ id })).promotion).toMatchObject({ status: 'rejected', reason: 'Trùng bộ có sẵn' })
  await lan.promotions.propose({ targetKind: 'plugin', targetId: id })
  const [again] = await minh.admin.installRequests.list({})
  await minh.admin.installRequests.approve({ requestId: again!.requestId, scope: all })
  expect(await actions()).toEqual(expect.arrayContaining(['install_promotion.reject', 'install_promotion.approve']))
  const d = await lan.plugins.get({ id })
  expect([d.company, d.canManage]).toEqual([true, false])
  const [s] = await api.deps.systemDb.select().from(schema.skill).where(eq(schema.skill.installId, id))
  expect(s!.ownerKind).toBe('org')
  expect((await api.deps.systemDb.transaction((tx) => readSkill(tx, api.deps.env.masterKey, { id: s!.id })))!.body).toBe('Thân lap-bao-gia-b2b.')
  expect(await minh.admin.installRequests.list({})).toEqual([])
})

test('thêm nguồn cho công ty: phạm vi, nhật ký không chứa khoá; sửa phạm vi; gỡ', async () => {
  const { connectorId } = await minh.admin.pluginsApi.addSource({ kind: 'openapi', url: `http://erp.thu.test:${fake.port}/openapi.json`, label: 'ERP An Phát', auth: { type: 'bearer' }, enabled: ['list_invoices'], key: 'tok-erp-khong-lo-9999', scope: { all: false, spaceIds: [], departmentIds: [d1] } })
  expect((await api.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.id, connectorId)))[0]).toMatchObject({ ownerUserId: null, scope: { all: false, spaceIds: [], departmentIds: [d1] } })
  await minh.admin.pluginsApi.setScope({ kind: 'source', id: connectorId, scope: all })
  await minh.admin.pluginsApi.remove({ kind: 'source', id: connectorId })
  expect(await actions()).toEqual(expect.arrayContaining(['source.add', 'source.scope', 'source.archive']))
  const details = JSON.stringify((await api.deps.systemDb.select().from(schema.auditEvent)).map((a) => a.detail))
  expect(details).not.toContain('tok-erp-khong-lo-9999')
})

test('chính sách: mục sai bị từ chối; lưu chuẩn hoá; tắt tự cài ghi nhật ký và "Cần xử lý" đếm đồ cá nhân còn chạy', async () => {
  await expect(minh.admin.orgPolicy.set({ internalAllow: ['erp.anphat.local', '*'] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Mục không hợp lệ: *' })
  await lan.sources.save({ kind: 'openapi', url: `http://erp.thu.test:${fake.port}/openapi.json`, label: 'ERP cá nhân', auth: { type: 'none' }, enabled: ['list_invoices'] })
  expect(await minh.admin.orgPolicy.set({ memberInstall: false, internalAllow: ['ERP.anphat.local', '10.20.0.0/16', '127.0.0.1'] })).toEqual({ memberInstall: false, internalAllow: ['erp.anphat.local', '10.20.0.0/16', '127.0.0.1/32'], chatShare: true })
  expect(await actions()).toEqual(expect.arrayContaining(['policy.member_install', 'policy.internal_allow']))
  const o = await minh.admin.overview({})
  expect(o.todo.personalInstalls).toBe(1)
  expect((await minh.admin.pluginsApi.list({})).personal).toEqual([expect.objectContaining({ kind: 'openapi', name: 'ERP cá nhân', ownerName: 'Lan' })])
})

test('chatShare: mặc định bật, tắt thì get trả false và có nhật ký, bật lại; thành viên thường không đổi được', async () => {
  expect((await minh.admin.orgPolicy.get({})).chatShare).toBe(true)
  expect(await minh.admin.orgPolicy.set({ chatShare: false })).toMatchObject({ chatShare: false })
  expect((await minh.admin.orgPolicy.get({})).chatShare).toBe(false)
  // Thành viên thường đọc cờ qua me.get (nút Chia sẻ ở web).
  expect((await thao.me.get()).chatShare).toBe(false)
  const logs = (await api.deps.systemDb.select().from(schema.auditEvent)).filter((a) => a.action === 'policy.chat_share')
  expect(logs.map((a) => a.detail)).toEqual([{ chatShare: false }])
  await expect(thao.admin.orgPolicy.set({ chatShare: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await minh.admin.orgPolicy.set({ chatShare: true })).toMatchObject({ chatShare: true })
  expect((await thao.me.get()).chatShare).toBe(true)
  expect((await minh.admin.orgPolicy.get({})).chatShare).toBe(true)
})

test('đồ cá nhân của người khác: đề xuất, sửa phạm vi, gỡ đều NOT_FOUND kể cả quản trị; duyệt sau khi người đề xuất gỡ thì báo lỗi, không đổi gì', async () => {
  await minh.admin.orgPolicy.set({ memberInstall: true })
  const { connectorId } = await lan.sources.save({ kind: 'openapi', url: `http://erp.thu.test:${fake.port}/openapi.json`, label: 'ERP riêng Lan', auth: { type: 'none' }, enabled: ['list_invoices'] })
  await expect(thao.promotions.propose({ targetKind: 'connector', targetId: connectorId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.promotions.propose({ targetKind: 'connector', targetId: connectorId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.admin.pluginsApi.setScope({ kind: 'source', id: connectorId, scope: all })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.admin.pluginsApi.remove({ kind: 'source', id: connectorId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await lan.promotions.propose({ targetKind: 'connector', targetId: connectorId })
  const r = (await minh.admin.installRequests.list({})).find((x) => x.targetId === connectorId)!
  expect(r).toMatchObject({ kindLabel: 'OpenAPI', operations: 1, requesterName: 'Lan' })
  await expect(thao.admin.installRequests.approve({ requestId: r.requestId, scope: all })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(minh.admin.installRequests.approve({ requestId: r.requestId, scope: { all: false, spaceIds: ['khong-co'], departmentIds: [] } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(minh.admin.installRequests.reject({ requestId: r.requestId, reason: '   ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await lan.sources.remove({ connectorId })
  expect((await minh.admin.installRequests.list({})).some((x) => x.targetId === connectorId)).toBe(false)
  await expect(minh.admin.installRequests.approve({ requestId: r.requestId, scope: all })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Nguồn không còn là đồ cá nhân của người đề xuất' })
  expect((await api.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.id, connectorId)))[0]!.ownerUserId).not.toBeNull()
})

test('sửa phạm vi plugin công ty: skill của bản cài theo phạm vi mới; nhật ký duyệt không chứa thân skill', async () => {
  const { items } = await minh.admin.pluginsApi.list({})
  const p = items.find((x) => x.name === 'hoa-don-dien-tu')!
  await minh.admin.pluginsApi.setScope({ kind: 'plugin', id: p.id, scope: all })
  expect((await minh.admin.pluginsApi.list({})).items.find((x) => x.id === p.id)).toMatchObject({ scope: all, scopeText: 'Toàn công ty' })
  expect((await thao.plugins.list({})).some((x) => x.id === p.id)).toBe(true)
  const [s] = await api.deps.systemDb.select().from(schema.skill).where(eq(schema.skill.installId, p.id))
  expect(s!.allSpaces).toBe(true)
  expect(await actions()).toContain('plugin.scope')
  const details = JSON.stringify((await api.deps.systemDb.select().from(schema.auditEvent)).map((a) => a.detail))
  expect(details).not.toContain('Thân lap-bao-gia-b2b')
  await expect(lan.admin.pluginsApi.setScope({ kind: 'plugin', id: p.id, scope: all })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await minh.admin.pluginsApi.remove({ kind: 'plugin', id: p.id })
  expect(await actions()).toContain('plugin.uninstall')
  expect((await minh.admin.pluginsApi.list({})).items.some((x) => x.id === p.id)).toBe(false)
})

test('duyệt nguồn phạm vi hẹp: che query của đường dẫn tệp, gỡ dùng chung của bot ngoài phạm vi, nhật ký duyệt/từ chối có tên; sửa phạm vi cũng gỡ', async () => {
  const { connectorId } = await lan.sources.save({ kind: 'openapi', url: `http://erp.thu.test:${fake.port}/openapi.json?token=bi-mat-de-xuat`, label: 'ERP có token', auth: { type: 'bearer' }, enabled: ['list_invoices'], key: 'tok-lan-1234' })
  const [conn] = await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, connectorId))
  const lanBot = (await lan.bots.list({}))[0]!.id, thaoBot = (await thao.bots.list({}))[0]!.id
  const lanId = (await lan.me.get()).user.id
  await api.deps.systemDb.insert(schema.botConnection).values([{ botId: lanBot, connectorId, connectionId: conn!.id, setBy: lanId }, { botId: thaoBot, connectorId, connectionId: conn!.id, setBy: lanId }])
  await lan.promotions.propose({ targetKind: 'connector', targetId: connectorId })
  let r = (await minh.admin.installRequests.list({})).find((x) => x.targetId === connectorId)!
  await minh.admin.installRequests.reject({ requestId: r.requestId, reason: 'Chưa cần' })
  await lan.promotions.propose({ targetKind: 'connector', targetId: connectorId })
  r = (await minh.admin.installRequests.list({})).find((x) => x.targetId === connectorId)!
  await minh.admin.installRequests.approve({ requestId: r.requestId, scope: { all: false, spaceIds: [], departmentIds: [d1] } })
  const [c] = await api.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.id, connectorId))
  expect(c!.specSourceUrl).toBe(`http://erp.thu.test:${fake.port}/openapi.json`)
  expect((await minh.sources.get({ connectorId })).specSourceUrl).not.toContain('bi-mat-de-xuat')
  expect((await api.deps.systemDb.select().from(schema.botConnection).where(eq(schema.botConnection.connectorId, connectorId))).map((b) => b.botId)).toEqual([lanBot])
  const audit = await api.deps.systemDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.targetId, connectorId))
  expect(audit.find((a) => a.action === 'install_promotion.reject')!.detail).toMatchObject({ name: 'ERP có token' })
  expect(audit.find((a) => a.action === 'install_promotion.approve')!.detail).toMatchObject({ name: 'ERP có token', unboundBotIds: [thaoBot] })
  // Sửa phạm vi sang một space không có bot của Lan: gỡ nốt.
  const sp = (await minh.spaces.create({ name: 'Ban giám đốc' })).id
  await minh.admin.pluginsApi.setScope({ kind: 'source', id: connectorId, scope: { all: false, spaceIds: [sp], departmentIds: [] } })
  expect(await api.deps.systemDb.select().from(schema.botConnection).where(eq(schema.botConnection.connectorId, connectorId))).toEqual([])
})

test('MCP cá nhân: đề xuất lên công ty, thấy chờ và bị từ chối ở Kết nối; duyệt xong nằm ở Plugin và API, sửa phạm vi, gỡ thì xoá kết nối', async () => {
  const lanId = (await lan.me.get()).user.id
  const [m] = await api.deps.systemDb.insert(schema.connector).values({ orgId: (await minh.me.get()).org.id, kind: 'mcp', label: 'crm-rieng-lan', url: 'https://crm.anphat.test/mcp', oauth: null, ownerUserId: lanId, createdBy: lanId }).returning()
  const row = async () => (await lan.connections.list({})).available.find((a) => a.id === m!.id)
  expect(await row()).toMatchObject({ promotable: true, promotion: null })
  await lan.promotions.propose({ targetKind: 'connector', targetId: m!.id })
  expect((await row())!.promotion).toMatchObject({ status: 'pending' })
  let r = (await minh.admin.installRequests.list({})).find((x) => x.targetId === m!.id)!
  expect(r).toMatchObject({ kindLabel: 'MCP', mcp: 1 })
  await minh.admin.installRequests.reject({ requestId: r.requestId, reason: 'Đặt tên lại' })
  expect((await row())!.promotion).toMatchObject({ status: 'rejected', reason: 'Đặt tên lại' })
  await lan.promotions.propose({ targetKind: 'connector', targetId: m!.id })
  r = (await minh.admin.installRequests.list({})).find((x) => x.targetId === m!.id)!
  await minh.admin.installRequests.approve({ requestId: r.requestId, scope: all })
  expect((await lan.connections.list({})).available.find((a) => a.id === m!.id)).toMatchObject({ company: true })
  expect((await lan.connections.list({})).available.find((a) => a.id === m!.id)!.promotable).toBeUndefined()
  expect((await minh.admin.pluginsApi.list({})).items).toContainEqual(expect.objectContaining({ kind: 'mcp', id: m!.id, name: 'crm-rieng-lan', detail: 'MCP', scopeText: 'Toàn công ty' }))
  await minh.admin.pluginsApi.setScope({ kind: 'source', id: m!.id, scope: { all: false, spaceIds: [], departmentIds: [d1] } })
  expect((await minh.admin.pluginsApi.list({})).items.find((x) => x.id === m!.id)).toMatchObject({ scopeText: 'Phòng Kế toán' })
  const orgId = (await minh.me.get()).org.id
  await api.deps.systemDb.insert(schema.connection).values({ orgId, connectorId: m!.id, userId: lanId, accountLabel: 'lan' })
  await minh.admin.pluginsApi.remove({ kind: 'source', id: m!.id })
  expect((await api.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.id, m!.id)))[0]!.archivedAt).not.toBeNull()
  expect(await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, m!.id))).toEqual([])
  expect((await minh.admin.pluginsApi.list({})).items.some((x) => x.id === m!.id)).toBe(false)
})

test('MCP từ plugin công ty: không nằm ở Kết nối của công ty, không gỡ riêng được ở đó; không nằm như mục MCP riêng ở Plugin và API', async () => {
  const minhId = (await minh.me.get()).user.id, orgId = (await minh.me.get()).org.id
  await api.deps.systemDb.insert(schema.pluginInstall).values({ id: 'pl-mcp', orgId, ownerUserId: null, repoUrl: 'https://github.com/an-phat/x', ref: 'main', commitSha: SHA, name: 'x', manifest: { description: '', taken: [], skipped: [] }, createdBy: minhId })
  const [m] = await api.deps.systemDb.insert(schema.connector).values({ orgId, kind: 'mcp', label: 'mcp-cua-plugin', url: 'https://p.anphat.test/mcp', oauth: null, ownerUserId: null, installId: 'pl-mcp', createdBy: minhId }).returning()
  expect((await minh.orgConnect.get({})).servers.some((s) => s.id === m!.id)).toBe(false)
  await expect(minh.orgConnect.removeServer({ id: m!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await minh.admin.pluginsApi.list({})).items.some((x) => x.id === m!.id)).toBe(false)
  await expect(minh.admin.pluginsApi.remove({ kind: 'source', id: m!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})
