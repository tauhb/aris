import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, saveSkill, schema, type Db } from '@aris/db'
import { handleSkillCall, skillRoutes } from '../src/skills.ts'
import { BUILTIN_SKILLS } from '../src/skills-builtin/index.ts'

const NAMES = ['app-pages', 'data-tables', 'office', 'office-docx', 'office-export-pdf', 'office-pptx', 'office-recalculate', 'office-render', 'office-xlsx', 'workflow']
const OFFICE = NAMES.filter((n) => n !== 'app-pages' && n !== 'data-tables' && n !== 'workflow')
const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'A', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'N', ownerId: 'u1' })
  // GĐ 5D: skill cá nhân chỉ có hiệu lực khi chủ skill còn là thành viên công ty (resolveBotCapabilities đọc bảng member).
  await db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
})
afterAll(async () => { await end(); await t?.drop() })

const call = (tool: 'skills.list' | 'skills.read', args: Record<string, unknown> = {}) =>
  handleSkillCall({ db, master }, 'space:s1', { type: 'computer.call', callId: 'x', botId: 'b1', tool, args })

test('có đủ bảy skill Office, thân đã chỉnh cho máy của aris', () => {
  expect(BUILTIN_SKILLS.map((s) => s.name)).toEqual(NAMES)
  for (const s of BUILTIN_SKILLS.filter((x) => OFFICE.includes(x.name))) {
    expect(s.description.length).toBeGreaterThan(10)
    expect(s.body).toContain('Chỉnh từ dsh-skill-office (MIT)')
    for (const bad of ['load_workspace_dependencies', 'present(', 'dsoffice', 'LibreOffice Kit', '<node>', 'sidecar']) expect(s.body, `${s.name}: ${bad}`).not.toContain(bad)
  }
  const all = BUILTIN_SKILLS.filter((x) => OFFICE.includes(x.name)).map((s) => s.body).join('\n')
  expect(all).toContain('attach_file')
  expect(all).toContain('uploads/')
  expect(all).toContain('soffice --headless --convert-to pdf --outdir')
  expect(all).toContain('pdftoppm -png -r 80 -f 1 -l 3')
  expect(all).toContain('soffice --headless --convert-to xlsx')
})

test('ảnh trang là cho người dùng; bot kiểm bằng chữ (pdftotext); thiếu lệnh trên máy người dùng nối thì báo, không cài', () => {
  const all = BUILTIN_SKILLS.filter((x) => OFFICE.includes(x.name)).map((s) => s.body).join('\n')
  expect(all).not.toMatch(/image-reading tool/i)
  const render = BUILTIN_SKILLS.find((s) => s.name === 'office-render')!.body
  expect(render).toContain('pdftotext -layout -f 1 -l 3')
  expect(render).toContain('không bao giờ mở tệp PNG bằng nó')
  expect(render).toContain('máy bot chuẩn của aris')
  const office = BUILTIN_SKILLS.find((s) => s.name === 'office')!.body
  expect(office).toContain('máy bot chuẩn của aris')
  expect(office).toContain('command -v soffice')
  expect(office).toContain('thay vì tự cài')
})

test('lệnh shell nhắc trong skill đều có trong image', () => {
  // pdftotext: poppler-utils trong image (đã kiểm `command -v pdftotext` trên aris-computer:5c).
  const inImage = new Set(['soffice', 'pdftoppm', 'pdftotext', 'python3', 'pandoc', 'mkdir', 'mktemp', 'head', 'aris-office'])
  const cmds = new Set<string>()
  for (const s of BUILTIN_SKILLS.filter((x) => OFFICE.includes(x.name))) for (const m of s.body.matchAll(/```text\n([\s\S]*?)```/g)) for (const line of m[1]!.split('\n')) { const c = line.trim().split(/\s+/)[0]; if (c) cmds.add(c) }
  for (const c of cmds) expect(inImage.has(c), c).toBe(true)
})

test('skill Office viết tiếng Việt và dạy dùng aris-office', () => {
  const VI = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i
  const get = (n: string) => BUILTIN_SKILLS.find((s) => s.name === n)!
  for (const n of OFFICE) {
    expect(get(n).description, n).toMatch(VI)
    expect(get(n).body, n).toMatch(VI)
    for (const en of ['Check and deliver', 'Create and edit', 'Deliver with', 'Quote each path', 'Rules that apply']) expect(get(n).body, `${n}: ${en}`).not.toContain(en)
  }
  for (const n of ['office', 'office-docx', 'office-pptx', 'office-xlsx']) for (const k of ['aris-office inspect', 'aris-office check']) expect(get(n).body, `${n}: ${k}`).toContain(k)
  expect(get('office-docx').body).toContain('aris-office replace')
  expect(get('office-pptx').body).toContain('aris-office replace')
  expect(get('office-pptx').body).toContain('aris-office slides')
  expect(get('office-xlsx').body).toContain('aris-office set')
  expect(get('office').body).toContain('command -v aris-office')
  expect(get('office-render').body).toContain('Đã kiểm nội dung và cấu trúc; chưa kiểm được bằng mắt.')
})

test('mọi bot thấy mọi skill có sẵn, skill tool trả thân đã chỉnh; skill của chủ tên office thắng', async () => {
  const names = () => call('skills.list').then((r) => (JSON.parse(r.text) as Array<{ name: string }>).map((x) => x.name))
  expect(await names()).toEqual(NAMES)
  const r = await call('skills.read', { name: 'office-pptx' })
  expect(r.ok).toBe(true)
  expect(JSON.parse(r.text).body).toBe(BUILTIN_SKILLS.find((s) => s.name === 'office-pptx')!.body)
  expect((await call('skills.read', { name: 'khong-co' })).ok).toBe(false)

  await db.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'office', description: 'của tôi', body: 'BẢN CỦA CHỦ', source: 'manual' }))
  expect(await names()).toEqual(NAMES)
  expect(JSON.parse((await call('skills.read', { name: 'office' })).text).body).toBe('BẢN CỦA CHỦ')
})

test('route: /builtin trả name, description, body; /bots/:id ghi nguồn builtin; skills.list không có skill có sẵn', async () => {
  const app = skillRoutes({ db, master, changed: () => {} })
  const b = await (await app.request('/builtin')).json() as { skills: Array<{ name: string; description: string; body: string }> }
  expect(b.skills.map((s) => s.name)).toEqual(NAMES)
  expect(b.skills[0]).toEqual(BUILTIN_SKILLS[0])
  const f = await (await app.request('/bots/b1')).json() as { skills: Array<{ name: string; source: string }> }
  expect(f.skills.find((s) => s.name === 'office-docx')?.source).toBe('builtin')
  expect(f.skills.find((s) => s.name === 'office')?.source).toBe('manual')
  const l = await (await app.request('/?userId=u1&orgId=o1')).json() as { skills: Array<{ name: string }> }
  expect(l.skills.map((s) => s.name)).toEqual(['office'])
})

test('có skill app-pages: mô tả không rỗng, nêu công cụ và đường thư viện', () => {
  const s = BUILTIN_SKILLS.find((x) => x.name === 'app-pages')
  expect(s?.description.length).toBeGreaterThan(10)
  for (const k of ['publish_app', 'request_public_app', '/a-lib/1/chart.umd.js', 'asset/']) expect(s!.body).toContain(k)
  // Luật tên tệp kèm (khớp assetNameOk) và cách gọi mermaid (đã kiểm chạy được dưới CSP trang, không 'unsafe-eval').
  for (const k of ['tối đa 64 ký tự', 'không dấu cách', '<pre class="mermaid">', 'mermaid.initialize({ startOnLoad: true })']) expect(s!.body).toContain(k)
})

test('skill app-pages nói cách trang gọi quy trình (NC25b): thư viện aris-app.js, aris.runWorkflow, chủ trang gắn mã, link công khai không chạy', () => {
  const s = BUILTIN_SKILLS.find((x) => x.name === 'app-pages')!
  for (const k of ['/a-lib/1/aris-app.js', 'aris.runWorkflow(', 'aris.canRunWorkflow', 'tab Quy trình', 'Đăng nhập Aris để dùng', 'e.code']) expect(s.body).toContain(k)
})
