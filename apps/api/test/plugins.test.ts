import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { makeTarGz, startFakeGithubApi, startFakeMcp, type FakeGithubApi, type FakeMcp, type TarSpec } from '@aris/testkit'
import { readSkill, saveSkill, schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

const SHA1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', SHA2 = 'b2c3d4e5f60718293a4b5c6d7e8f901234567890'
let api: TestApi, gh: FakeGithubApi, mcp: FakeMcp
let minh: ReturnType<typeof rpcClient>, lan: ReturnType<typeof rpcClient>, thao: ReturnType<typeof rpcClient>
let orgId: string, lanId: string
const skill = (name: string, desc: string, body: string) => `---\nname: ${name}\ndescription: ${desc}\n---\n${body}\n`
const top = (sha: string) => `an-phat-ban-hang-b2b-${sha.slice(0, 7)}`
const tree = (sha: string, over: Partial<Record<string, string | null>> = {}): TarSpec[] => {
  const files: Record<string, string | null> = {
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'ban-hang-b2b', version: sha === SHA1 ? '1.2.0' : '1.3.0', description: 'Bộ bán hàng B2B' }),
    'skills/lap-bao-gia-b2b/SKILL.md': skill('lap-bao-gia-b2b', 'Lập báo giá B2B', 'Lập báo giá theo bảng giá đại lý.'),
    'skills/viet-email-khach/SKILL.md': skill('viet-email-khach', 'Viết email cho khách', 'Viết email lịch sự.'),
    'skills/doi-chieu-don/SKILL.md': skill('doi-chieu-don', 'Đối chiếu đơn', 'Đối chiếu từng dòng.'),
    '.mcp.json': JSON.stringify({ mcpServers: { 'crm-banhang': { type: 'http', url: `${mcp.url}/mcp` }, 'excel-local': { command: 'npx' } } }),
    'hooks/hooks.json': '{}',
    ...over,
  }
  return Object.entries(files).filter(([, v]) => v !== null).map(([p, text]) => ({ path: `${top(sha)}/${p}`, text: text! }))
}
const URL_ = 'https://github.com/an-phat/ban-hang-b2b'

beforeAll(async () => {
  gh = await startFakeGithubApi()
  mcp = await startFakeMcp({ tools: [{ name: 'tim_khach', description: 'Tìm khách', inputSchema: { type: 'object' } }] })
  gh.repo({ owner: 'an-phat', repo: 'ban-hang-b2b', refs: { main: SHA1 }, tarballs: { [SHA1]: makeTarGz(tree(SHA1)) } })
  api = await startTestApi({ runtime: 'real', env: { ARIS_GITHUB_API_URL: gh.url, ARIS_GITHUB_CODELOAD_URL: gh.url } })
  api.deps.env.sourceTesting = { alwaysBlocked: () => false }
  api.deps.env.connectorEgress = { lookup: async () => ['127.0.0.1'], ca: mcp.ca, ports: [mcp.port], isBlocked: (ip) => ip !== '127.0.0.1' }
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  await minh.members.invite({ email: 'thao@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  thao = rpcClient(api, await api.signUp('thao@anphat.vn', 'Thảo'))
  orgId = (await minh.me.get()).org.id; lanId = (await lan.me.get()).user.id
  await api.deps.systemDb.insert(schema.orgPolicy).values({ orgId, internalAllow: ['127.0.0.1/32'] })
  await lan.skills.create({ name: 'viet-email-khach', description: 'của Lan', body: 'riêng', allSpaces: true, spaceIds: [] })
})
afterAll(async () => { await gh?.close(); await mcp?.close(); await api?.close() })

let installId = ''
test('xem trước: ghim commit, Sẽ lấy (skill, đổi tên vì trùng, MCP từ xa) và Bỏ qua (MCP stdio, Hook)', async () => {
  const p = await lan.plugins.preview({ url: URL_ })
  if (p.kind !== 'plugin') throw new Error('phải là plugin')
  expect([p.name, p.version, p.commitSha, p.ref]).toEqual(['ban-hang-b2b', '1.2.0', SHA1, 'main'])
  expect(p.taken).toEqual([
    { type: 'skill', name: 'doi-chieu-don', detail: 'Skill', description: 'Đối chiếu đơn', renamedFrom: null },
    { type: 'skill', name: 'lap-bao-gia-b2b', detail: 'Skill', description: 'Lập báo giá B2B', renamedFrom: null },
    { type: 'skill', name: 'ban-hang-b2b-viet-email-khach', detail: 'Đổi tên vì trùng', description: 'Viết email cho khách', renamedFrom: 'viet-email-khach' },
    { type: 'mcp', name: 'crm-banhang', detail: 'MCP từ xa', description: `${mcp.url}/mcp`, renamedFrom: null },
  ])
  expect(p.skipped).toEqual([{ path: 'excel-local', reason: 'MCP stdio' }, { path: 'hooks', reason: 'Hook' }])
})

test('cài: bản cài ghim commit, skill source plugin mã hoá như skill cá nhân, nguồn MCP cùng chủ; MCP không cần đăng nhập được nối thẳng', async () => {
  installId = (await lan.plugins.install({ url: URL_, commitSha: SHA1 })).id
  const [ins] = await api.deps.systemDb.select().from(schema.pluginInstall).where(eq(schema.pluginInstall.id, installId))
  expect(ins).toMatchObject({ ownerUserId: lanId, commitSha: SHA1, ref: 'main', name: 'ban-hang-b2b', version: '1.2.0', repoUrl: URL_ })
  const skills = await api.deps.systemDb.select().from(schema.skill).where(eq(schema.skill.installId, installId))
  expect(skills.map((s) => [s.name, s.source, s.ownerKind, s.allSpaces]).sort()).toEqual([
    ['ban-hang-b2b-viet-email-khach', 'plugin', 'user', true], ['doi-chieu-don', 'plugin', 'user', true], ['lap-bao-gia-b2b', 'plugin', 'user', true],
  ])
  const lap = skills.find((s) => s.name === 'lap-bao-gia-b2b')!
  expect(lap.body).not.toContain('Lập báo giá')
  expect((await api.deps.systemDb.transaction((tx) => readSkill(tx, api.deps.env.masterKey, { id: lap.id })))!.body).toBe('Lập báo giá theo bảng giá đại lý.')
  expect(lap.sourceUrl).toBe(`${URL_}/blob/${SHA1}/skills/lap-bao-gia-b2b/SKILL.md`)
  const [cn] = await api.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.installId, installId))
  expect(cn).toMatchObject({ kind: 'mcp', label: 'crm-banhang', ownerUserId: lanId, oauth: null })
  expect(await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, cn!.id))).toHaveLength(1)
  expect(await lan.plugins.list({})).toEqual([{ id: installId, name: 'ban-hang-b2b', version: '1.2.0', commitShort: SHA1.slice(0, 7), skills: 3, sources: 1, company: false, mine: true }])
  expect(await thao.plugins.list({})).toEqual([])
  await expect(thao.plugins.get({ id: installId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('skill plugin chỉ đọc; Nhân bản để sửa tạo skill cá nhân manual cùng thân', async () => {
  const lap = (await lan.plugins.get({ id: installId })).skills.find((s) => s.name === 'lap-bao-gia-b2b')!
  await expect(lan.skills.update({ id: lap.id, body: 'sửa bậy' })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Skill của plugin chỉ đọc; bấm Nhân bản để sửa' })
  await expect(lan.skills.archive({ id: lap.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const c = await lan.plugins.cloneSkill({ skillId: lap.id })
  expect(c.name).toBe('lap-bao-gia-b2b-copy')
  const [row] = await api.deps.systemDb.select().from(schema.skill).where(eq(schema.skill.id, c.id))
  expect(row).toMatchObject({ source: 'manual', installId: null, ownerUserId: lanId })
  expect((await api.deps.systemDb.transaction((tx) => readSkill(tx, api.deps.env.masterKey, { id: c.id })))!.body).toBe('Lập báo giá theo bảng giá đại lý.')
  expect((await lan.skills.list({})).find((s) => s.id === lap.id)?.pluginName).toBe('ban-hang-b2b')
})

test('kiểm bản mới: cùng commit thì đã mới nhất; commit mới thì khác biệt thêm/đổi/bỏ; Cập nhật áp trong một giao dịch, skill bị bỏ lưu trữ và gỡ gán', async () => {
  expect(await lan.plugins.check({ id: installId })).toEqual({ upToDate: true })
  gh.repo({ owner: 'an-phat', repo: 'ban-hang-b2b', refs: { main: SHA2 }, tarballs: { [SHA1]: makeTarGz(tree(SHA1)), [SHA2]: makeTarGz(tree(SHA2, {
    'skills/lap-bao-gia-b2b/SKILL.md': skill('lap-bao-gia-b2b', 'Lập báo giá B2B', 'Lập báo giá, thêm chiết khấu.'),
    'skills/doi-chieu-don/SKILL.md': null,
    'commands/tom-tat-don.md': '---\ndescription: Tóm tắt đơn\n---\nTóm tắt 5 dòng.',
  })) } })
  const diff = await lan.plugins.check({ id: installId })
  expect(diff).toEqual({ upToDate: false, commitSha: SHA2, version: '1.3.0', added: ['tom-tat-don'], changed: ['lap-bao-gia-b2b'], removed: ['doi-chieu-don'] })
  const removed = (await lan.plugins.get({ id: installId })).skills.find((s) => s.name === 'doi-chieu-don')!
  // Bot Aris trong space Cá nhân của Lan (provisionNewUser tạo sẵn): gán skill sắp bị bỏ để thấy gỡ gán.
  const botId = (await lan.bots.list({}))[0]!.id
  await api.deps.systemDb.insert(schema.skillBot).values({ skillId: removed.id, botId, orgId })
  await lan.plugins.update({ id: installId, commitSha: SHA2 })
  const d = await lan.plugins.get({ id: installId })
  expect([d.commitSha, d.version]).toEqual([SHA2, '1.3.0'])
  expect(d.skills.map((s) => s.name).sort()).toEqual(['ban-hang-b2b-viet-email-khach', 'lap-bao-gia-b2b', 'tom-tat-don'])
  expect((await api.deps.systemDb.select().from(schema.skill).where(eq(schema.skill.id, removed.id)))[0]!.archivedAt).not.toBeNull()
  expect(await api.deps.systemDb.select().from(schema.skillBot).where(eq(schema.skillBot.skillId, removed.id))).toEqual([])
  const lap = d.skills.find((s) => s.name === 'lap-bao-gia-b2b')!
  expect((await api.deps.systemDb.select().from(schema.skillRevision).where(eq(schema.skillRevision.skillId, lap.id)))).toHaveLength(1)
})

test('gỡ: bản cài, skill, nguồn MCP lưu trữ; chỉ chủ gỡ được', async () => {
  await expect(minh.plugins.uninstall({ id: installId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await lan.plugins.uninstall({ id: installId })
  expect(await lan.plugins.list({})).toEqual([])
  expect((await api.deps.systemDb.select().from(schema.skill).where(eq(schema.skill.installId, installId))).every((s) => s.archivedAt !== null)).toBe(true)
  const [cn] = await api.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.installId, installId))
  expect(cn!.archivedAt).not.toBeNull()
  expect(await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, cn!.id))).toEqual([]) // không để lại kết nối
})

test('nhân bản skill plugin của người khác: NOT_FOUND', async () => {
  const { id } = await lan.plugins.install({ url: `${URL_}/commit/${SHA1}`, commitSha: SHA1 })
  const sk = (await lan.plugins.get({ id })).skills[0]!
  await expect(thao.plugins.cloneSkill({ skillId: sk.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(thao.plugins.update({ id, commitSha: SHA2 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await lan.plugins.uninstall({ id })
})

test('marketplace: liệt kê để chọn, cài plugin đã chọn trên cùng commit', async () => {
  const SHA3 = 'c3d4e5f60718293a4b5c6d7e8f9012345678901a'
  const t3 = 'an-phat-kho-plugin-c3d4e5f'
  gh.repo({ owner: 'an-phat', repo: 'kho-plugin', refs: { main: SHA3 }, tarballs: { [SHA3]: makeTarGz([
    { path: `${t3}/.claude-plugin/marketplace.json`, text: JSON.stringify({ plugins: [{ name: 'hoa-don-dien-tu', source: './plugins/hoa-don' }] }) },
    { path: `${t3}/plugins/hoa-don/.claude-plugin/plugin.json`, text: JSON.stringify({ name: 'hoa-don-dien-tu', version: '0.1.0' }) },
    { path: `${t3}/plugins/hoa-don/skills/xuat-hoa-don/SKILL.md`, text: skill('xuat-hoa-don', 'Xuất hoá đơn', 'Xuất hoá đơn điện tử.') },
  ]) } })
  const list = await lan.plugins.preview({ url: 'https://github.com/an-phat/kho-plugin' })
  expect(list).toMatchObject({ kind: 'marketplace', commitSha: SHA3, plugins: [{ name: 'hoa-don-dien-tu', pick: 'plugins/hoa-don', reason: null }] })
  const p = await lan.plugins.preview({ url: 'https://github.com/an-phat/kho-plugin', pick: 'plugins/hoa-don' })
  expect(p).toMatchObject({ kind: 'plugin', name: 'hoa-don-dien-tu', subdir: 'plugins/hoa-don' })
  const { id } = await lan.plugins.install({ url: 'https://github.com/an-phat/kho-plugin', pick: 'plugins/hoa-don', commitSha: SHA3 })
  expect((await lan.plugins.get({ id })).subdir).toBe('plugins/hoa-don')
})

test('member_install tắt thì nhân sự không cài được; GitHub giới hạn báo câu rõ', async () => {
  await api.deps.systemDb.update(schema.orgPolicy).set({ memberInstall: false }).where(eq(schema.orgPolicy.orgId, orgId))
  await expect(lan.plugins.install({ url: URL_, commitSha: SHA2 })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Công ty chưa cho nhân sự tự cài plugin và thêm nguồn API.' })
  await api.deps.systemDb.update(schema.orgPolicy).set({ memberInstall: true }).where(eq(schema.orgPolicy.orgId, orgId))
  gh.rateLimit(true)
  await expect(lan.plugins.preview({ url: URL_ })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'GitHub đang giới hạn, thử lại sau' })
  gh.rateLimit(false)
  await expect(lan.plugins.preview({ url: 'https://gitlab.com/a/b' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Dán đường dẫn repo GitHub công khai, ví dụ https://github.com/an-phat/ban-hang-b2b' })
})

test('giới hạn: quá số lần phân tích mỗi phút của một người, và quá 2 phân tích cùng lúc', async () => {
  const env = api.deps.env, keep = env.sourcePreviewPerMinute
  env.sourcePreviewPerMinute = 2
  await thao.plugins.preview({ url: URL_ }); await thao.plugins.preview({ url: URL_ })
  await expect(thao.plugins.preview({ url: URL_ })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' })
  env.sourcePreviewPerMinute = keep
  const r = await Promise.allSettled([minh.plugins.preview({ url: URL_ }), lan.plugins.preview({ url: URL_ }), lan.plugins.preview({ url: `${URL_}/tree/main` }), minh.plugins.preview({ url: URL_ })])
  expect(r.some((x) => x.status === 'rejected' && (x.reason as { code?: string }).code === 'TOO_MANY_REQUESTS')).toBe(true)
  expect(r.some((x) => x.status === 'fulfilled')).toBe(true)
})

test('skill của plugin công ty: quản trị cũng không sửa hay lưu trữ ở mục Skill công ty', async () => {
  const minhId = (await minh.me.get()).user.id
  await api.deps.systemDb.insert(schema.pluginInstall).values({ id: 'pl-cty', orgId, ownerUserId: null, repoUrl: URL_, ref: 'main', commitSha: SHA1, name: 'ban-hang-b2b', manifest: { description: '', taken: [], skipped: [] }, createdBy: minhId })
  const sk = await api.deps.systemDb.transaction((tx) => saveSkill(tx, api.deps.env.masterKey, { ownerKind: 'org', orgId, spaceId: null, ownerUserId: minhId, name: 'skill-cty-plugin', description: 'd', body: 'thân', source: 'plugin' }))
  await api.deps.systemDb.update(schema.skill).set({ installId: 'pl-cty' }).where(eq(schema.skill.id, sk.id))
  const scope = { all: true, spaceIds: [], departmentIds: [] }
  await expect(minh.admin.skills.save({ id: sk.id, name: 'skill-cty-plugin', description: 'd', body: 'sửa', scope, mandatory: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(minh.admin.skills.archive({ id: sk.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await minh.plugins.get({ id: 'pl-cty' })).canManage).toBe(true)
  expect((await lan.plugins.get({ id: 'pl-cty' })).canManage).toBe(false)
  await expect(lan.plugins.uninstall({ id: 'pl-cty' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('cập nhật không tin commitSha của client: khác commit server phân giải thì CONFLICT, không ghi gì', async () => {
  api.deps.env.sourcePreviewPerMinute = 1000
  const { id } = await lan.plugins.install({ url: `${URL_}/commit/${SHA1}`, commitSha: SHA1 })
  await expect(lan.plugins.update({ id, commitSha: 'd'.repeat(40) })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Có bản mới hơn, kiểm lại' })
  expect((await lan.plugins.get({ id })).commitSha).toBe(SHA1)
  // Bản cài ghim commit giữ ref là sha đó: chỉ nhận đúng sha ấy.
  await expect(lan.plugins.update({ id, commitSha: SHA2 })).rejects.toMatchObject({ code: 'CONFLICT' })
  await lan.plugins.update({ id, commitSha: SHA1 })
  expect((await lan.plugins.get({ id })).commitSha).toBe(SHA1)
  await lan.plugins.uninstall({ id })
})

test('cài không tin commitSha của client: URL không ghim thì phải đúng commit mới nhất của ref; URL ghim thì chỉ đúng sha đó', async () => {
  api.deps.env.sourcePreviewPerMinute = 1000
  await expect(lan.plugins.install({ url: URL_, commitSha: SHA1 })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Repo vừa có commit mới, xem trước lại' }) // main đã ở SHA2
  await expect(lan.plugins.install({ url: URL_, commitSha: 'd'.repeat(40) })).rejects.toMatchObject({ code: 'CONFLICT' })
  await expect(lan.plugins.install({ url: `${URL_}/commit/${SHA1}`, commitSha: SHA2 })).rejects.toMatchObject({ code: 'CONFLICT' })
  const { id } = await lan.plugins.install({ url: URL_, commitSha: SHA2 })
  expect((await lan.plugins.get({ id })).commitSha).toBe(SHA2)
  await lan.plugins.uninstall({ id })
})

test('member_install tắt: đồ cá nhân không cập nhật được bản thêm skill hay MCP; bản chỉ đổi hay bỏ thì được', async () => {
  api.deps.env.sourcePreviewPerMinute = 1000
  const S = ['1', '2', '3', '4'].map((c) => c.repeat(40)), t = (sha: string) => `an-phat-cap-nhat-${sha.slice(0, 7)}`
  const gz = (sha: string, files: Record<string, string>) => makeTarGz(Object.entries({ '.claude-plugin/plugin.json': JSON.stringify({ name: 'cap-nhat' }), ...files }).map(([p, text]) => ({ path: `${t(sha)}/${p}`, text })))
  const base = { 'skills/mot/SKILL.md': skill('mot', 'Một', 'Thân một.'), 'skills/hai/SKILL.md': skill('hai', 'Hai', 'Thân hai.') }
  const tarballs = {
    [S[0]!]: gz(S[0]!, base),
    [S[1]!]: gz(S[1]!, { ...base, 'skills/ba/SKILL.md': skill('ba', 'Ba', 'Thân ba.') }),
    [S[2]!]: gz(S[2]!, { 'skills/mot/SKILL.md': skill('mot', 'Một', 'Thân một, đã sửa.') }),
    [S[3]!]: gz(S[3]!, { 'skills/mot/SKILL.md': skill('mot', 'Một', 'Thân một, đã sửa.'), '.mcp.json': JSON.stringify({ mcpServers: { 'crm-moi': { type: 'http', url: `${mcp.url}/mcp` } } }) }),
  }
  const at = (sha: string) => gh.repo({ owner: 'an-phat', repo: 'cap-nhat', refs: { main: sha }, tarballs })
  at(S[0]!)
  const { id } = await lan.plugins.install({ url: 'https://github.com/an-phat/cap-nhat', commitSha: S[0]! })
  await api.deps.systemDb.update(schema.orgPolicy).set({ memberInstall: false }).where(eq(schema.orgPolicy.orgId, orgId))
  try {
    const off = { code: 'FORBIDDEN', message: 'Công ty đang tắt việc tự cài; nhờ quản trị cập nhật' }
    at(S[1]!) // thêm skill
    await expect(lan.plugins.check({ id })).rejects.toMatchObject(off)
    await expect(lan.plugins.update({ id, commitSha: S[1]! })).rejects.toMatchObject(off)
    at(S[2]!) // chỉ đổi và bỏ
    expect(await lan.plugins.check({ id })).toMatchObject({ upToDate: false, added: [], changed: ['mot'], removed: ['hai'] })
    await lan.plugins.update({ id, commitSha: S[2]! })
    expect((await lan.plugins.get({ id })).commitSha).toBe(S[2])
    at(S[3]!) // thêm MCP
    await expect(lan.plugins.check({ id })).rejects.toMatchObject(off)
    await expect(lan.plugins.update({ id, commitSha: S[3]! })).rejects.toMatchObject(off)
  } finally {
    await api.deps.systemDb.update(schema.orgPolicy).set({ memberInstall: true }).where(eq(schema.orgPolicy.orgId, orgId))
  }
  await lan.plugins.uninstall({ id })
})
