import { randomBytes } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, startFakeGithub, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, readSkill, runMigrations, saveSkill, saveTeachDraft, schema, type Db } from '@aris/db'
import { Activity } from '../src/computers/activity.ts'
import { Leases } from '../src/computers/lease.ts'
import { Teach } from '../src/computers/teach.ts'
import type { SkillDraft } from '../src/computers/teach-draft.ts'
import { GITHUB_NET } from '../src/skill-github.ts'
import { effectiveSkillsForBot, freeName, handleSkillCall, skillRoutes, skillSpaces, skillsForBot } from '../src/skills.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>

const DRAFT: SkillDraft = {
  name: 'xem-cong-no', description: 'Dùng khi cần xem công nợ An Phát theo tháng', whenToUse: 'Khi được hỏi công nợ An Phát',
  inputs: [{ key: 'thang', label: 'Tháng', example: '10' }],
  secrets: [{ label: 'Mật khẩu An Phát', how: 'fill_secret', secretName: 'anphat/mat-khau' }],
  steps: [{ text: 'Mở trang An Phát', tool: 'browser_navigate' }, { text: 'Điền mật khẩu', tool: 'fill_secret' }, { text: 'Chọn tháng {{thang}} rồi đọc dòng Tổng', tool: 'browser_act' }],
  check: 'Thấy dòng Tổng', output: 'Tổng công nợ của tháng', approval: 'Không gửi hay sửa gì', onError: 'Báo lại người dùng',
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Minh Anh', email: 'u1@x.vn' }, { id: 'u2', name: 'Lan', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' }])
  await db.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Khác', ownerId: 'u1' }])
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await db.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await db.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u2', name: 'Lan bot' }])
  await db.insert(schema.thread).values([{ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' }, { id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b2' }])
  await db.insert(schema.computer).values({ id: 'c1', orgId: 'o1', spaceId: 's1' })
})
afterAll(async () => { await end(); await t?.drop() })

const put = (spaceId: string, owner: string, name: string, body = `# ${name}\nthân của ${name}`) =>
  db.transaction((tx) => saveSkill(tx, master, { spaceId, ownerUserId: owner, name, description: `Dùng khi cần ${name}`, body, source: 'manual' }))
const list = async (botId: string, scope = 's1') => {
  const r = await handleSkillCall({ db, master }, `space:${scope}`, { type: 'computer.call', callId: 'x', botId, tool: 'skills.list', args: {} })
  expect(r.ok).toBe(true)
  return (JSON.parse(r.text) as Array<{ name: string; description: string }>).map((s) => s.name)
}

test('skillsForBot: skill của chủ bot cùng space; bỏ skill người khác (kể cả gán, 5D), khác space, đã lưu trữ', async () => {
  await put('s1', 'u1', 'cua-chu-bot')
  await put('s2', 'u1', 'khac-space')
  await put('s1', 'u2', 'cua-nguoi-khac')
  const gan = await put('s1', 'u2', 'duoc-gan')
  await db.insert(schema.skillBot).values({ skillId: gan.id, botId: 'b1', orgId: 'o1' })
  const cu = await put('s1', 'u1', 'da-luu-tru')
  await db.update(schema.skill).set({ archivedAt: new Date() }).where(eq(schema.skill.id, cu.id))

  const got = (await skillsForBot(db, master, 'b1')).filter((x) => !x.name.startsWith('office') && x.name !== 'app-pages' && x.name !== 'data-tables' && x.name !== 'workflow')
  // 5D: gán chỉ hiệu lực với skill công ty khớp phạm vi hoặc skill cá nhân của chủ bot; skill của u2 gán cho bot của u1 không vào.
  expect(got.map((s) => s.name)).toEqual(['cua-chu-bot'])
  expect(got[0]).toEqual({ name: 'cua-chu-bot', description: 'Dùng khi cần cua-chu-bot', body: '# cua-chu-bot\nthân của cua-chu-bot' })
  expect((await list('b1')).filter((n) => !n.startsWith('office') && n !== 'app-pages' && n !== 'data-tables' && n !== 'workflow')).toEqual(['cua-chu-bot'])
  // Bot của u2 thấy skill của u2 trong space, không thấy của u1.
  expect((await list('b2')).filter((n) => !n.startsWith('office') && n !== 'app-pages' && n !== 'data-tables' && n !== 'workflow')).toEqual(['cua-nguoi-khac', 'duoc-gan'])
})

test('bridge-call: skills.read trả thân; bot ngoài scope của runner bị từ chối', async () => {
  const r = await handleSkillCall({ db, master }, 'space:s1', { type: 'computer.call', callId: 'r', botId: 'b1', tool: 'skills.read', args: { name: 'cua-chu-bot' } })
  expect(JSON.parse(r.text)).toMatchObject({ name: 'cua-chu-bot', body: '# cua-chu-bot\nthân của cua-chu-bot' })
  const gan = await handleSkillCall({ db, master }, 'space:s1', { type: 'computer.call', callId: 'g', botId: 'b1', tool: 'skills.read', args: { name: 'duoc-gan' } })
  expect(gan).toMatchObject({ ok: false, text: expect.stringContaining('[NOT_FOUND]') })
  const miss = await handleSkillCall({ db, master }, 'space:s1', { type: 'computer.call', callId: 'm', botId: 'b1', tool: 'skills.read', args: { name: 'cua-nguoi-khac' } })
  expect(miss).toMatchObject({ ok: false, text: expect.stringContaining('[NOT_FOUND]') })
  const other = await handleSkillCall({ db, master }, 'space:s2', { type: 'computer.call', callId: 'o', botId: 'b1', tool: 'skills.list', args: {} })
  expect(other).toMatchObject({ ok: false, text: expect.stringContaining('[DENIED]') })
})

let changed: string[]
let prompts: Array<{ botId: string; runId: string; text: string; mode: string }>
let cards: Array<Record<string, unknown>>
let teach: Teach

beforeEach(() => {
  changed = []; prompts = []; cards = []
  const manager = { forBot: async () => 'c1', computerIdOf: async () => 'c1', isExternal: async () => false, call: (async () => ({ ok: true })) as never }
  const leases = new Leases({ db, master, manager, saveFrame: async () => null as never, activity: new Activity() })
  const projector = {
    postCard: async (_b: string, _r: string | undefined, card: Record<string, unknown>) => { cards.push(card); return 'm1' },
    updateCard: async (_m: string, card: Record<string, unknown>) => { cards.push(card) },
  }
  teach = new Teach({
    db, master, manager, leases, projector, saveFrame: async () => null, drainMs: 0, drafter: async () => {},
    prompt: async (p) => { prompts.push(p) },
    skillsChanged: (spaceId) => { changed.push(spaceId) },
  })
})

/** Phiên dạy thật (có thẻ teach), dừng rồi gắn nháp như bộ soạn đã xong. */
async function draftSession(draft: unknown = DRAFT): Promise<string> {
  const { sessionId } = await teach.start({ botId: 'b1', userId: 'u1' })
  await teach.stop({ sessionId, userId: 'u1' })
  await db.transaction((tx) => saveTeachDraft(tx, master, { id: sessionId, draft, state: 'draft', error: null }))
  return sessionId
}

test('trial: mở lượt chạy trong thread của bot với chỉ dẫn tạm; bản nháp không vào catalog', async () => {
  const sessionId = await draftSession()
  const { runId } = await teach.trial({ sessionId, userId: 'u1', inputs: { thang: '9' } })
  const [run] = await db.select().from(schema.run).where(eq(schema.run.id, runId))
  expect(run).toMatchObject({ threadId: 'th1', botId: 'b1' })
  const [s] = await db.select().from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
  expect(s).toMatchObject({ state: 'trial', trialRunId: runId })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toMatchObject({ botId: 'b1', runId, mode: 'followup' })
  expect(prompts[0].text).toContain('Chạy thử skill nháp xem-cong-no với đầu vào: Tháng = 9')
  expect(prompts[0].text).toContain('Chọn tháng {{thang}} rồi đọc dòng Tổng')
  // Tin người dùng trong chat chỉ có câu ngắn, không chép thân nháp.
  const msgs = await db.select().from(schema.message).where(eq(schema.message.runId, runId))
  expect(msgs).toHaveLength(1)
  expect(await list('b1')).not.toContain('xem-cong-no')

  // Thiếu đầu vào thì báo lỗi; lượt đang chạy thì không mở lượt thử thứ hai.
  await expect(teach.trial({ sessionId, userId: 'u1', inputs: {} })).rejects.toThrow(/Tháng/)
  await expect(teach.trial({ sessionId, userId: 'u1', inputs: { thang: '8' } })).rejects.toThrow(/đang chạy/)

  await db.update(schema.run).set({ status: 'completed', endedAt: new Date() }).where(eq(schema.run.id, runId))
  await teach.observeRun(runId)
  expect(cards.at(-1)).toMatchObject({ label: 'Chạy thử xong', trialRunId: runId, trialStatus: 'completed' })
  // Người không có quyền điều khiển không chạy thử được.
  await expect(teach.trial({ sessionId, userId: 'u2', inputs: { thang: '9' } })).rejects.toThrow(/quyền/)
})

test('save: kiểm lại nháp, ghi skill taught và gán bot, báo skills.changed, bridge-call thấy skill mới', async () => {
  const sessionId = await draftSession()
  await expect(teach.save({ sessionId, userId: 'u1', draft: { ...DRAFT, name: 'Xem Cong No' } })).rejects.toThrow(/kebab-case/)
  const r = await teach.save({ sessionId, userId: 'u1', draft: { ...DRAFT, description: 'Dùng khi cần xem công nợ (đã sửa)' } })
  expect(r.name).toBe('xem-cong-no')
  const sk = await db.transaction((tx) => readSkill(tx, master, { id: r.skillId }))
  expect(sk).toMatchObject({ source: 'taught', ownerUserId: 'u1', spaceId: 's1', teachSessionId: sessionId, description: 'Dùng khi cần xem công nợ (đã sửa)' })
  expect(sk!.body).toContain('## Các bước')
  const bots = await db.select().from(schema.skillBot).where(eq(schema.skillBot.skillId, r.skillId))
  expect(bots.map((b) => b.botId)).toEqual(['b1'])
  const [s] = await db.select().from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
  expect(s).toMatchObject({ state: 'saved', skillId: r.skillId })
  expect(changed).toEqual(['s1'])
  expect(await list('b1')).toContain('xem-cong-no')
  expect(cards.at(-1)).toMatchObject({ state: 'saved', skillId: r.skillId })

  // Tên trùng skill của chính người dùng: lỗi kèm gợi ý hậu tố -2.
  const again = await draftSession()
  await expect(teach.save({ sessionId: again, userId: 'u1', draft: DRAFT })).rejects.toThrow(/xem-cong-no-2/)
  await expect(teach.save({ sessionId, userId: 'u1', draft: DRAFT })).rejects.toThrow(/đã lưu/)
})

test('kho tối thiểu: liệt kê, sửa, gán/bỏ gán bot, lưu trữ thì bot không còn thấy', async () => {
  const app = skillRoutes({ db, master, changed: (spaceId) => { changed.push(spaceId) } })
  const call = (method: string, path: string, body?: unknown) => app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const res = await call('GET', '/?userId=u1&orgId=o1')
  const { skills } = await res.json() as { skills: Array<{ id: string; name: string; bots: string[] }> }
  const one = skills.find((s) => s.name === 'xem-cong-no')!
  expect(one.bots).toEqual(['b1'])
  expect(skills.map((s) => s.name)).not.toContain('cua-nguoi-khac')

  expect((await call('PATCH', `/${one.id}`, { userId: 'u2', body: 'x' })).status).toBe(403)
  expect((await call('PATCH', `/${one.id}`, { userId: 'u1', name: 'cua-chu-bot' })).status).toBe(400)
  expect((await call('PATCH', `/${one.id}`, { userId: 'u1', body: '# sửa\nbước mới' })).status).toBe(200)
  const got = await (await call('GET', `/${one.id}?userId=u1`)).json() as { body: string }
  expect(got.body).toBe('# sửa\nbước mới')

  expect((await call('DELETE', `/${one.id}/bots/b1?userId=u1`)).status).toBe(200)
  expect(await list('b1')).toContain('xem-cong-no') // vẫn là skill của chủ bot
  expect(await list('b2')).not.toContain('xem-cong-no')
  expect((await call('POST', `/${one.id}/bots`, { userId: 'u1', botId: 'b2' })).status).toBe(200)
  // 5D: skill cá nhân của u1 gán cho bot của u2 không có hiệu lực.
  expect(await list('b2')).not.toContain('xem-cong-no')

  expect((await call('DELETE', `/${one.id}?userId=u1`)).status).toBe(200)
  expect(await list('b1')).not.toContain('xem-cong-no')
  expect(await list('b2')).not.toContain('xem-cong-no')
  expect(changed.length).toBeGreaterThanOrEqual(4)
})

test('phạm vi: bot ở space B thấy skill all_spaces và skill tích B của chủ, không thấy skill chỉ ở A; chủ rời B thì hết; gán skill của người khác không hiệu lực', async () => {
  await db.insert(schema.space).values({ id: 'sb', orgId: 'o1', name: 'Space B', ownerId: 'u2' })
  await db.insert(schema.spaceMember).values([{ spaceId: 'sb', userId: 'u1', orgId: 'o1', role: 'member' }, { spaceId: 'sb', userId: 'u2', orgId: 'o1', role: 'owner' }])
  await db.insert(schema.bot).values({ id: 'bb', orgId: 'o1', spaceId: 'sb', ownerId: 'u1', name: 'Bot B' })
  const mk = (owner: string, name: string, scope?: { allSpaces: boolean; spaceIds: string[] }, description = `Dùng khi cần ${name}`) =>
    db.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: owner, name, description, body: `thân ${name}`, source: 'manual', scope }))
  await mk('u1', 'pv-chi-o-a')
  await mk('u1', 'pv-moi-space', { allSpaces: true, spaceIds: [] })
  await mk('u1', 'pv-tich-b', { allSpaces: false, spaceIds: ['sb'] })
  await mk('u1', 'pv-trung-ten', { allSpaces: true, spaceIds: [] }, 'của chủ bot')
  const gan = await mk('u2', 'pv-trung-ten', undefined, 'được gán')
  await db.insert(schema.skillBot).values({ skillId: gan.id, botId: 'bb', orgId: 'o1' })

  const pv = async () => (await effectiveSkillsForBot(db, 'bb')).filter((x) => x.name.startsWith('pv-'))
  expect(await pv()).toEqual([
    { id: expect.any(String), name: 'pv-moi-space', description: 'Dùng khi cần pv-moi-space', source: 'manual' },
    { id: expect.any(String), name: 'pv-tich-b', description: 'Dùng khi cần pv-tich-b', source: 'manual' },
    { id: expect.any(String), name: 'pv-trung-ten', description: 'của chủ bot', source: 'manual' },
  ])
  expect((await pv()).find((x) => x.name === 'pv-trung-ten')!.id).not.toBe(gan.id)
  expect(await list('bb', 'sb')).toEqual(expect.arrayContaining(['pv-moi-space', 'pv-tich-b', 'pv-trung-ten']))
  // Bot b1 ở space gốc A vẫn thấy skill chỉ ở A.
  expect(await list('b1')).toEqual(expect.arrayContaining(['pv-chi-o-a', 'pv-moi-space', 'pv-tich-b']))

  await db.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 'sb'), eq(schema.spaceMember.userId, 'u1')))
  expect((await pv()).map((x) => x.name)).toEqual([])
  await db.insert(schema.spaceMember).values({ spaceId: 'sb', userId: 'u1', orgId: 'o1', role: 'member' })

  // Bot của u2 ở B: skill của u1 gán cho nó không hiệu lực; skill cá nhân của chính u2 chỉ ở A mà được gán thì có (gán không cần phạm vi space).
  await db.insert(schema.bot).values({ id: 'bb2', orgId: 'o1', spaceId: 'sb', ownerId: 'u2', name: 'Bot B2' })
  const k = await mk('u1', 'pv-gan-cho-nguoi-khac')
  await db.insert(schema.skillBot).values({ skillId: k.id, botId: 'bb2', orgId: 'o1' })
  const names2 = async () => (await effectiveSkillsForBot(db, 'bb2')).map((x) => x.name)
  expect(await names2()).not.toContain('pv-gan-cho-nguoi-khac')
  const mine = await mk('u2', 'pv-cua-chu-chi-o-a')
  expect(await names2()).not.toContain('pv-cua-chu-chi-o-a')
  await db.insert(schema.skillBot).values({ skillId: mine.id, botId: 'bb2', orgId: 'o1' })
  expect(await names2()).toContain('pv-cua-chu-chi-o-a')

  // Bot đã xoá: không có danh mục.
  await db.update(schema.bot).set({ deletedAt: new Date() }).where(eq(schema.bot.id, 'bb2'))
  await expect(effectiveSkillsForBot(db, 'bb2')).rejects.toThrow('không có bot')
})

test('route: tạo skill viết tay đủ trường, tên trùng CONFLICT, phạm vi sai bị từ chối; đổi phạm vi báo mọi space bị ảnh hưởng; danh mục theo bot', async () => {
  changed = []
  const app = skillRoutes({ db, master, changed: (spaceId) => { changed.push(spaceId) } })
  const call = (method: string, path: string, body?: unknown) => app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const base = { userId: 'u1', orgId: 'o1', name: 'tao-tay', description: 'Viết tay', body: '# Bước', allSpaces: false, spaceIds: ['s1'], botIds: ['b1'] }
  const res = await call('POST', '/', base)
  expect(res.status).toBe(200)
  const { id } = await res.json() as { id: string }
  expect(await db.transaction((tx) => readSkill(tx, master, { id }))).toMatchObject({ source: 'manual', spaceId: 's1', allSpaces: false, spaceIds: ['s1'], body: '# Bước' })
  expect((await db.select().from(schema.skillBot).where(eq(schema.skillBot.skillId, id))).map((r) => r.botId)).toEqual(['b1'])
  expect(changed).toEqual(['s1'])

  const dup = await call('POST', '/', base)
  expect(dup.status).toBe(409)
  expect(await dup.json()).toMatchObject({ code: 'CONFLICT', message: 'Bạn đã có skill tên này' })
  expect((await call('POST', '/', { ...base, name: 'tao-tay-2', spaceIds: ['s2'] })).status).toBe(400) // u1 không là thành viên s2
  expect((await call('POST', '/', { ...base, name: 'tao-tay-3', spaceIds: [] })).status).toBe(400) // không chọn space nào
  expect((await call('POST', '/', { ...base, name: 'tao-tay-4', botIds: ['bb'] })).status).toBe(400) // bot ở space ngoài phạm vi
  expect((await db.select().from(schema.skill).where(eq(schema.skill.name, 'tao-tay-4')))).toEqual([])

  // Chỉ skill trong công ty đang hỏi.
  expect((await (await call('GET', '/?userId=u1&orgId=o-khac')).json() as { skills: unknown[] }).skills).toEqual([])
  const listed = await (await call('GET', '/?userId=u1&orgId=o1')).json() as { skills: Array<Record<string, unknown>> }
  expect(listed.skills.find((x) => x.id === id)).toMatchObject({ name: 'tao-tay', source: 'manual', allSpaces: false, spaceIds: ['s1'], bots: ['b1'] })
  expect(listed.skills.map((x) => x.name)).toContain('pv-tich-b') // mọi skill của mình, không theo space

  changed = []
  expect((await call('PATCH', `/${id}`, { userId: 'u1', spaceIds: ['s1', 'sb'] })).status).toBe(200)
  expect(new Set(changed)).toEqual(new Set(['s1', 'sb']))
  expect(await list('bb', 'sb')).toContain('tao-tay')
  expect((await call('PATCH', `/${id}`, { userId: 'u1', spaceIds: ['s2'] })).status).toBe(400)
  expect((await call('PATCH', `/${id}`, { userId: 'u2', allSpaces: true })).status).toBe(403)
  changed = []
  expect((await call('PATCH', `/${id}`, { userId: 'u1', spaceIds: [] })).status).toBe(200)
  expect(new Set(changed)).toEqual(new Set(['s1', 'sb'])) // sb mất skill: vẫn phải báo
  expect(await list('bb', 'sb')).not.toContain('tao-tay')
  expect((await call('POST', `/${id}/bots`, { userId: 'u1', botId: 'bb' })).status).toBe(400)

  // Tích B rồi chủ rời B: list không còn B; gửi lại phạm vi cũ hay bật "Tất cả space" vẫn được.
  expect((await call('PATCH', `/${id}`, { userId: 'u1', spaceIds: ['s1', 'sb'] })).status).toBe(200)
  await db.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 'sb'), eq(schema.spaceMember.userId, 'u1')))
  try {
    const mineNow = await (await call('GET', '/?userId=u1&orgId=o1')).json() as { skills: Array<{ id: string; spaceIds: string[] }> }
    expect(mineNow.skills.find((x) => x.id === id)!.spaceIds).toEqual(['s1'])
    expect((await (await call('GET', `/${id}?userId=u1`)).json() as { spaceIds: string[] }).spaceIds).toEqual(['s1'])
    expect((await call('PATCH', `/${id}`, { userId: 'u1', allSpaces: true })).status).toBe(200)
    expect((await call('PATCH', `/${id}`, { userId: 'u1', allSpaces: false, spaceIds: ['s1', 'sb'] })).status).toBe(400) // hàng cũ đã bỏ: thêm lại space đã rời bị từ chối
    expect((await call('PATCH', `/${id}`, { userId: 'u1', allSpaces: false, spaceIds: ['s1'] })).status).toBe(200)
  } finally { await db.insert(schema.spaceMember).values({ spaceId: 'sb', userId: 'u1', orgId: 'o1', role: 'member' }) }

  const forBot = await (await call('GET', '/bots/bb')).json() as { skills: Array<Record<string, unknown>> }
  expect(forBot.skills.find((x) => x.name === 'pv-moi-space')).toEqual({ name: 'pv-moi-space', description: 'Dùng khi cần pv-moi-space', source: 'manual' })
  expect((await call('GET', '/bots/khong-co')).status).toBe(404)
})

test('khác tổ chức: skill all_spaces của chủ bot ở tổ chức khác không vào danh mục bot', async () => {
  await db.insert(schema.organization).values({ id: 'o2', name: 'O2', slug: 'o2' })
  await db.insert(schema.space).values({ id: 's9', orgId: 'o2', name: 'Tổ chức khác', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's9', userId: 'u1', orgId: 'o2', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's9', orgId: 'o2', wrappedKey: newWrappedSpaceKey(master, 's9') })
  await db.transaction((tx) => saveSkill(tx, master, { spaceId: 's9', ownerUserId: 'u1', name: 'o2-moi-space', description: 'd', body: 'THAN-O2', source: 'manual', scope: { allSpaces: true, spaceIds: [] } }))
  expect((await effectiveSkillsForBot(db, 'b1')).map((x) => x.name)).not.toContain('o2-moi-space')
  expect((await skillsForBot(db, master, 'b1')).map((x) => x.body)).not.toContain('THAN-O2')
})

test('tên skill có sẵn (Office): tạo hay đổi tên bị từ chối; xem trước GitHub đề xuất tên khác', async () => {
  const fake = await startFakeGithub()
  try {
    const net = () => ({ ...GITHUB_NET, timeoutMs: 5000, rawBase: fake.url, ca: fake.ca, ports: [fake.port], lookup: async () => ['127.0.0.1'], isBlocked: (ip: string) => ip !== '127.0.0.1' })
    const app = skillRoutes({ db, master, changed: () => {}, githubNet: net })
    const call = (method: string, path: string, body?: unknown) => app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    const base = { userId: 'u1', orgId: 'o1', description: 'd', body: '# b', allSpaces: false, spaceIds: ['s1'], botIds: [] }
    const dup = await call('POST', '/', { ...base, name: 'office-docx' })
    expect(dup.status).toBe(409)
    expect(await dup.json()).toMatchObject({ message: 'Tên trùng skill có sẵn, chọn tên khác' })
    const { id } = await (await call('POST', '/', { ...base, name: 'ten-thuong' })).json() as { id: string }
    expect((await call('PATCH', `/${id}`, { userId: 'u1', name: 'office' })).status).toBe(409)

    fake.put('/acme/skills/main/office/SKILL.md', '---\nname: office\ndescription: Office\n---\n# Thân')
    const p = await (await call('POST', '/github/preview', { url: 'https://github.com/acme/skills/blob/main/office/SKILL.md' })).json() as { name: string; note: string }
    expect(p.name).toBe('office-github')
    expect(p.note).toContain('trùng skill có sẵn')
  } finally { await fake.close() }
})

test('skill công ty (tác giả u1) không đi đường cá nhân: PATCH 403, không liệt kê, freeName không coi là trùng; vào danh mục bot theo phạm vi công ty', async () => {
  const app = skillRoutes({ db, master, changed: () => {} })
  const call = (method: string, path: string, body?: unknown) => app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const org = await db.transaction(async (tx) => {
    const r = await saveSkill(tx, master, { ownerKind: 'org', orgId: 'o1', spaceId: null, ownerUserId: 'u1', name: 'quy-dinh-cong-ty', description: 'Quy định', body: 'thân công ty', source: 'manual' })
    await tx.update(schema.skill).set({ allSpaces: true }).where(eq(schema.skill.id, r.id))
    return r
  })
  expect((await call('PATCH', `/${org.id}`, { userId: 'u1', body: 'sửa lén' })).status).toBe(403)
  expect((await call('GET', `/${org.id}?userId=u1`)).status).toBe(403)
  expect((await call('DELETE', `/${org.id}?userId=u1`)).status).toBe(403)
  expect((await call('POST', `/${org.id}/bots`, { userId: 'u1', botId: 'b1' })).status).toBe(403)
  expect((await db.transaction((tx) => readSkill(tx, master, { id: org.id })))?.body).toBe('thân công ty')
  const { skills } = await (await call('GET', '/?userId=u1&orgId=o1')).json() as { skills: Array<{ name: string }> }
  expect(skills.map((x) => x.name)).not.toContain('quy-dinh-cong-ty')
  expect(await freeName(db, 'u1', 'quy-dinh-cong-ty')).toBeNull()
  // 5D: skill công ty toàn công ty có trong danh mục mọi bot (qua resolveBotCapabilities, không qua đường cá nhân).
  expect((await effectiveSkillsForBot(db, 'b1')).find((x) => x.name === 'quy-dinh-cong-ty')).toMatchObject({ id: org.id, source: 'manual' })
  await db.update(schema.skill).set({ archivedAt: new Date() }).where(eq(schema.skill.id, org.id))
})

const orgSkill = (name: string, extra: { allSpaces?: boolean; mandatory?: boolean } = {}) => db.transaction(async (tx) => {
  const r = await saveSkill(tx, master, { ownerKind: 'org', orgId: 'o1', spaceId: null, ownerUserId: 'u1', name, description: `Công ty: ${name}`, body: `thân ${name}`, source: 'manual' })
  if (extra.allSpaces || extra.mandatory) await tx.update(schema.skill).set({ allSpaces: !!extra.allSpaces, mandatory: !!extra.mandatory }).where(eq(schema.skill.id, r.id))
  return r
})

test('skill công ty phạm vi phòng ban của chủ bot: có trong danh mục bot, thân đọc được qua skills.read; bot của người ngoài phòng ban không thấy; tắt thì biến mất', async () => {
  await db.insert(schema.department).values({ id: 'd-kt', orgId: 'o1', name: 'Kế toán' })
  await db.insert(schema.memberDepartment).values({ orgId: 'o1', userId: 'u2', departmentId: 'd-kt' })
  const k = await orgSkill('ct-ke-toan')
  await db.insert(schema.skillDepartment).values({ skillId: k.id, departmentId: 'd-kt', orgId: 'o1' })
  expect(await list('b2')).toContain('ct-ke-toan')
  expect(await list('b1')).not.toContain('ct-ke-toan')
  // Đổi skill công ty có thể đổi danh mục bot ở mọi space của công ty.
  const all = (await db.select({ id: schema.space.id }).from(schema.space).where(eq(schema.space.orgId, 'o1'))).map((x) => x.id).sort()
  expect(await skillSpaces(db, k.id)).toEqual(all)
  const r = await handleSkillCall({ db, master }, 'space:s1', { type: 'computer.call', callId: 'ct', botId: 'b2', tool: 'skills.read', args: { name: 'ct-ke-toan' } })
  expect(JSON.parse(r.text)).toMatchObject({ name: 'ct-ke-toan', description: 'Công ty: ct-ke-toan', body: 'thân ct-ke-toan' })
  expect((await skillsForBot(db, master, 'b2')).find((x) => x.name === 'ct-ke-toan')?.body).toBe('thân ct-ke-toan')
  // Quản trị tắt skill: biến mất khỏi danh mục và không đọc được.
  await db.update(schema.skill).set({ disabledAt: new Date() }).where(eq(schema.skill.id, k.id))
  expect(await list('b2')).not.toContain('ct-ke-toan')
  const miss = await handleSkillCall({ db, master }, 'space:s1', { type: 'computer.call', callId: 'ct2', botId: 'b2', tool: 'skills.read', args: { name: 'ct-ke-toan' } })
  expect(miss).toMatchObject({ ok: false, text: expect.stringContaining('[NOT_FOUND]') })
})

test('công tắc "Chỉ dùng skill được gán" bật và có gán: danh mục chỉ còn skill gán, bắt buộc và Office; chưa gán thì công tắc không hiệu lực', async () => {
  await db.insert(schema.bot).values({ id: 'b-only', orgId: 'o1', spaceId: 's1', ownerId: 'u2', name: 'Chỉ gán', skillsOnlyAssigned: true })
  const chung = await orgSkill('ct-chung', { allSpaces: true })
  const bb = await orgSkill('ct-bat-buoc', { allSpaces: true, mandatory: true })
  const rieng = await put('s1', 'u2', 'only-rieng')
  const gan = await put('s1', 'u2', 'only-gan')
  try {
    const names = async () => (await effectiveSkillsForBot(db, 'b-only')).map((x) => x.name)
    // Chưa gán: công tắc chưa có hiệu lực, thấy cả skill công ty và cá nhân.
    expect(await names()).toEqual(expect.arrayContaining(['ct-chung', 'ct-bat-buoc', 'only-rieng', 'only-gan']))
    await db.insert(schema.skillBot).values({ skillId: gan.id, botId: 'b-only', orgId: 'o1' })
    const got = await names()
    expect(got.filter((n) => !n.startsWith('office') && n !== 'app-pages' && n !== 'data-tables' && n !== 'workflow').sort()).toEqual(['ct-bat-buoc', 'only-gan'])
    expect(got).toEqual(expect.arrayContaining(['office']))
  } finally {
    await db.update(schema.skill).set({ archivedAt: new Date() }).where(inArray(schema.skill.id, [chung.id, bb.id, rieng.id, gan.id]))
  }
})

test('skill của bản cài plugin: chủ cũng không sửa, xoá, gán (403 chỉ đọc); GET / trả installId', async () => {
  await db.insert(schema.pluginInstall).values({ id: 'pl1', orgId: 'o1', ownerUserId: 'u1', repoUrl: 'https://github.com/a/b', ref: 'main', commitSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', name: 'ban-hang', manifest: { description: '', taken: [], skipped: [] }, createdBy: 'u1' })
  const sk = await put('s1', 'u1', 'tu-plugin')
  await db.update(schema.skill).set({ installId: 'pl1', source: 'plugin' }).where(eq(schema.skill.id, sk.id))
  const app = skillRoutes({ db, master, changed: () => {} })
  const call = (method: string, path: string, body?: unknown) => app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const { skills } = await (await call('GET', '/?userId=u1&orgId=o1')).json() as { skills: Array<{ name: string; installId: string | null }> }
  expect(skills.find((s) => s.name === 'tu-plugin')?.installId).toBe('pl1')
  const res = await call('PATCH', `/${sk.id}`, { userId: 'u1', body: 'sửa bậy' })
  expect(res.status).toBe(403)
  expect(await res.text()).toContain('Skill của plugin chỉ đọc; bấm Nhân bản để sửa')
  expect((await call('DELETE', `/${sk.id}?userId=u1`)).status).toBe(403)
  expect((await db.select().from(schema.skill).where(eq(schema.skill.id, sk.id)))[0]!.archivedAt).toBeNull()
  expect((await db.transaction((tx) => readSkill(tx, master, { id: sk.id })))!.body).toContain('thân của tu-plugin')
})
