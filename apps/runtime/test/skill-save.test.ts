// save_skill ở runtime: kiểm tên, giới hạn, bí mật, trùng tên; tạo, cập nhật (bản cũ ghi bot), thẻ skill_saved; hoàn tác qua route nội bộ.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, listSkillRevisions, newWrappedSpaceKey, putSecret, readSkill, runMigrations, saveSkill, schema, type Db } from '@aris/db'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { CHILD_TOOLS, SKILL_TOOLS } from '../bridge/index.js'
import { classify } from '../src/approvals/classify.ts'
import { handleSkillSaveCall, SKILL_DENIED, skillSaveRoutes, undoSkillSave } from '../src/skill-save.ts'
import { effectiveSkillsForBot } from '../src/skills.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const cards: Array<{ session: string; runId?: string; card: Record<string, any> }> = []
const changed: string[] = []
const projector = { postCard: async (session: string, runId: string | undefined, card: Record<string, unknown>) => { cards.push({ session, runId, card }); return 'm' } }
const deps = (extra: Partial<Parameters<typeof handleSkillSaveCall>[0]> = {}) => ({ db, master, projector, changed: (s: string) => { changed.push(s) }, ...extra })
const call = (args: Record<string, unknown>, o: { botId?: string; scope?: string; subagentId?: string; runId?: string } = {}, extra: Partial<Parameters<typeof handleSkillSaveCall>[0]> = {}) =>
  handleSkillSaveCall(deps(extra), `space:${o.scope ?? 's1'}`, { type: 'computer.call', callId: 'c', botId: o.botId ?? 'b1', runId: o.runId ?? 'r1', tool: 'skill.save', args, ...(o.subagentId ? { subagentId: o.subagentId } : {}) })
const ofName = async (name: string, owner = 'u1') => (await db.select().from(schema.skill).where(eq(schema.skill.name, name))).filter((s) => s.ownerUserId === owner && !s.archivedAt)
const body = async (id: string) => (await db.transaction((tx) => readSkill(tx, master, { id })))!

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Minh Anh', email: 'u1@x.vn' }, { id: 'u2', name: 'Lan', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await db.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' }, { id: 'm9', organizationId: 'o2', userId: 'u1', role: 'owner' }])
  await db.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Riêng', ownerId: 'u1' }, { id: 's9', orgId: 'o2', name: 'Tổ chức khác', ownerId: 'u1' }])
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }, { spaceId: 's9', userId: 'u1', orgId: 'o2', role: 'owner' }])
  await db.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }, { spaceId: 's9', orgId: 'o2', wrappedKey: newWrappedSpaceKey(master, 's9') }])
  await db.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u2', name: 'Bot của Lan' }])
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  // r1: chủ bot nhắn ở thread riêng. Các lượt khác: người khác, nhóm do người khác, bot giao, routine, nhóm do chủ.
  await db.insert(schema.run).values([
    { id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1' },
    { id: 'r-member', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u2' },
    { id: 'r-group-member', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', startedBy: 'u2' },
    { id: 'r-group-owner', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', startedBy: 'u1' },
    { id: 'r-bot', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', trigger: 'bot_message' },
    { id: 'r-routine', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', trigger: 'routine' },
  ])
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'anphat/mat-khau', value: 'XanhLa#2026', createdBy: 'u1' }))
})
afterAll(async () => { await end(); await t?.drop() })

test('tool cố định: schema tĩnh, mô tả tiếng Anh, không cho bot con, thuộc nhóm ghi nội bộ', () => {
  const [tool] = SKILL_TOOLS as Array<{ name: string; call: string; description: string; parameters: { required: string[]; additionalProperties: boolean; properties: Record<string, { maxLength?: number }> } }>
  expect(tool).toMatchObject({ name: 'save_skill', call: 'skill.save', description: "Save a reusable procedure as a skill for future turns. Creates or updates your owner's skill with this name. Skills are instructions only." })
  expect(tool!.parameters.required).toEqual(['name', 'description', 'body'])
  expect(tool!.parameters.additionalProperties).toBe(false)
  expect([tool!.parameters.properties.name!.maxLength, tool!.parameters.properties.description!.maxLength, tool!.parameters.properties.body!.maxLength]).toEqual([64, 300, 20000])
  expect(CHILD_TOOLS.has('save_skill')).toBe(false)
  expect(classify('save_skill')).toBe('internal')
})

test('tạo: nguồn bot, space gốc là space của bot, gán cho bot, thẻ skill_saved revision 0, model nhận một câu', async () => {
  cards.length = 0; changed.length = 0
  const r = await call({ name: 'doi-soat-kho', description: 'Dùng khi đối soát kho', body: '# Bước\n1. Mở sổ kho' })
  expect(r).toEqual({ type: 'computer.result', callId: 'c', ok: true, text: 'Đã lưu skill "doi-soat-kho".' })
  const [s] = await ofName('doi-soat-kho')
  expect(s).toMatchObject({ source: 'bot', spaceId: 's1', orgId: 'o1', allSpaces: false })
  expect((await body(s!.id))).toMatchObject({ body: '# Bước\n1. Mở sổ kho', spaceIds: ['s1'] })
  expect(await db.select().from(schema.skillBot).where(eq(schema.skillBot.skillId, s!.id))).toEqual([expect.objectContaining({ skillId: s!.id, botId: 'b1', orgId: 'o1' })])
  expect(cards).toEqual([{ session: 'b1', runId: 'r1', card: { kind: 'skill_saved', id: expect.any(String), skillId: s!.id, name: 'doi-soat-kho', created: true, revision: 0, ownerUserId: 'u1' } }])
  expect(changed).toContain('s1')
  expect((await effectiveSkillsForBot(db, 'b1')).map((x) => x.name)).toContain('doi-soat-kho')
})

test('cập nhật: cùng tên → sửa skill của chủ, giữ nguồn, bản cũ ghi bot; thẻ mang số bản cũ', async () => {
  const mine = await db.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'bao-cao-thang', description: 'cũ', body: 'THAN-CU', source: 'manual' }))
  cards.length = 0
  const r = await call({ name: 'bao-cao-thang', description: 'mới', body: 'THAN-MOI' })
  expect(r.ok).toBe(true)
  expect(await ofName('bao-cao-thang')).toHaveLength(1)
  const s = await body(mine.id)
  expect(s).toMatchObject({ body: 'THAN-MOI', description: 'mới', source: 'manual' })
  const revs = await db.transaction((tx) => listSkillRevisions(tx, master, mine.id))
  expect(revs[0]).toMatchObject({ body: 'THAN-CU', description: 'cũ', createdByBot: 'b1' })
  expect(cards[0]!.card).toMatchObject({ kind: 'skill_saved', skillId: mine.id, created: false, revision: revs[0]!.revision })
  // Cập nhật không gán thêm bot.
  expect(await db.select().from(schema.skillBot).where(eq(schema.skillBot.skillId, mine.id))).toEqual([])
})

test('đầu vào sai: tên, thân quá dài, thiếu trường, chuỗi giống khoá, giá trị bí mật của space → [SKILL_BAD_INPUT], không lưu, không thẻ', async () => {
  cards.length = 0
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ name: 'Doi Soat', description: 'd', body: 'b' }, /kebab-case/],
    [{ name: 'a'.repeat(65), description: 'd', body: 'b' }, /tối đa 64/],
    [{ name: 'qua-dai', description: 'd', body: 'x'.repeat(20_001) }, /body tối đa/],
    [{ name: 'mo-ta-dai', description: 'x'.repeat(301), body: 'b' }, /description tối đa/],
    [{ name: 'thieu-than', description: 'd' }, /thiếu body/],
    [{ name: 'co-khoa', description: 'd', body: 'Gọi API với sk-abcdefghijklmnop1234' }, /khoá API/],
    [{ name: 'co-mat-khau', description: 'd', body: 'Mật khẩu là XanhLa#2026' }, /bí mật của space/],
  ]
  for (const [args, why] of cases) {
    const r = await call(args)
    expect(r.ok).toBe(false)
    expect(r.text).toMatch(/^\[SKILL_BAD_INPUT\] /)
    expect(r.text).toMatch(why)
    expect(await ofName(String(args.name))).toEqual([])
  }
  expect(cards).toEqual([])
})

test('trùng skill có sẵn hay skill công ty bot đang thấy → lỗi; tên trùng skill của chủ ở tổ chức khác → lỗi', async () => {
  const r1 = await call({ name: 'office-docx', description: 'd', body: 'b' }, {}, { builtin: (n) => n === 'office-docx' })
  expect(r1.text).toBe('[SKILL_BAD_INPUT] Tên trùng skill có sẵn, chọn tên khác')
  // 5D: skill người khác gán cho bot không còn hiệu lực; skill công ty toàn công ty thì bot thấy, lưu trùng tên bị chặn.
  const ct = await db.transaction(async (tx) => {
    const r = await saveSkill(tx, master, { ownerKind: 'org', orgId: 'o1', spaceId: null, ownerUserId: 'u2', name: 'cua-cong-ty', description: 'd', body: 'THAN-CT', source: 'manual' })
    await tx.update(schema.skill).set({ allSpaces: true }).where(eq(schema.skill.id, r.id))
    return r
  })
  const r2 = await call({ name: 'cua-cong-ty', description: 'd', body: 'đè' })
  expect(r2.text).toBe('[SKILL_BAD_INPUT] Tên trùng skill có sẵn, chọn tên khác')
  expect((await body(ct.id)).body).toBe('THAN-CT')
  await db.update(schema.skill).set({ archivedAt: new Date() }).where(eq(schema.skill.id, ct.id))
  await db.transaction((tx) => saveSkill(tx, master, { spaceId: 's9', ownerUserId: 'u1', name: 'o-to-chuc-khac', description: 'd', body: 'b', source: 'manual' }))
  const r3 = await call({ name: 'o-to-chuc-khac', description: 'd', body: 'đè' })
  expect(r3.text).toMatch(/^\[SKILL_BAD_INPUT\] .*tổ chức khác/)
})

test('runner khác space hay bot con gọi → DENIED', async () => {
  expect((await call({ name: 'x-y', description: 'd', body: 'b' }, { scope: 's9' })).text).toMatch(/^\[DENIED\]/)
  expect((await call({ name: 'x-y', description: 'd', body: 'b' }, { subagentId: 'a1' })).text).toMatch(/^\[DENIED\]/)
  expect(await ofName('x-y')).toEqual([])
})

test('hoàn tác: skill mới → lưu trữ; cập nhật → khôi phục đúng bản cũ; skill đã đổi sau đó → CONFLICT; người khác → NOT_FOUND', async () => {
  const d = { db, master, changed: () => {} }
  cards.length = 0
  await call({ name: 'hoan-tac-moi', description: 'd', body: 'b' })
  const created = cards[0]!.card
  await expect(undoSkillSave(d, { userId: 'u2', skillId: created.skillId, revision: 0 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await undoSkillSave(d, { userId: 'u1', skillId: created.skillId, revision: 0 })
  expect(await ofName('hoan-tac-moi')).toEqual([])
  expect((await effectiveSkillsForBot(db, 'b1')).map((x) => x.name)).not.toContain('hoan-tac-moi')

  const mine = await db.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'hoan-tac-sua', description: 'cũ', body: 'BAN-1', source: 'manual' }))
  cards.length = 0
  await call({ name: 'hoan-tac-sua', description: 'mới', body: 'BAN-2' })
  const upd = cards[0]!.card
  // Bản 0 là skill bot vừa tạo; skill viết tay thì không lưu trữ bằng hoàn tác.
  await expect(undoSkillSave(d, { userId: 'u1', skillId: mine.id, revision: 0 })).rejects.toMatchObject({ code: 'CONFLICT' })
  await undoSkillSave(d, { userId: 'u1', skillId: mine.id, revision: upd.revision })
  expect(await body(mine.id)).toMatchObject({ body: 'BAN-1', description: 'cũ' })
  // Hoàn tác lần nữa: skill đã đổi sau lần lưu đó (lần khôi phục tạo bản mới).
  await expect(undoSkillSave(d, { userId: 'u1', skillId: mine.id, revision: upd.revision })).rejects.toMatchObject({ code: 'CONFLICT' })
  expect((await body(mine.id)).body).toBe('BAN-1')
})

test('route nội bộ POST /:id/undo: mã lỗi HTTP', async () => {
  const app = skillSaveRoutes({ db, master, changed: () => {} })
  const post = (id: string, b: unknown) => app.request(`/${id}/undo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })
  cards.length = 0
  await call({ name: 'qua-route', description: 'd', body: 'b' })
  const { skillId } = cards[0]!.card
  expect((await post(skillId, { userId: 'u2', revision: 0 })).status).toBe(404)
  expect((await post(skillId, { userId: 'u1', revision: 5 })).status).toBe(409)
  const ok = await post(skillId, { userId: 'u1', revision: 0 })
  expect(ok.status).toBe(200)
  expect(await ok.json()).toEqual({ ok: true })
})

test('chỉ lượt chủ bot nhắn: người khác, nhóm do người khác, bot giao, routine, không có lượt → [SKILL_DENIED], không ghi; nhóm do chủ thì lưu', async () => {
  cards.length = 0
  for (const runId of ['r-member', 'r-group-member', 'r-bot', 'r-routine', 'khong-co']) {
    const r = await call({ name: `tu-choi-${runId}`, description: 'd', body: 'b' }, { runId })
    expect(r).toMatchObject({ ok: false, text: SKILL_DENIED })
    expect(await ofName(`tu-choi-${runId}`)).toEqual([])
  }
  expect(cards).toEqual([])
  // Lượt của bot khác (r1 là của b1) không tính cho b2.
  expect((await call({ name: 'bot-khac', description: 'd', body: 'b' }, { botId: 'b2', runId: 'r1' })).text).toBe(SKILL_DENIED)
  expect((await call({ name: 'nhom-cua-chu', description: 'd', body: 'b' }, { runId: 'r-group-owner' })).ok).toBe(true)
  expect(await ofName('nhom-cua-chu')).toHaveLength(1)
})

test('skill của chủ cùng tên mà bot không thấy (chỉ ở space khác) → lỗi, thân giữ nguyên', async () => {
  const other = await db.transaction((tx) => saveSkill(tx, master, { spaceId: 's2', ownerUserId: 'u1', name: 'chi-o-s2', description: 'd', body: 'THAN-S2', source: 'manual' }))
  const r = await call({ name: 'chi-o-s2', description: 'd', body: 'đè' })
  expect(r.text).toBe('[SKILL_BAD_INPUT] Đã có skill tên này ở nơi khác; chọn tên khác.')
  expect((await body(other.id)).body).toBe('THAN-S2')
  expect(await db.select().from(schema.skillRevision).where(eq(schema.skillRevision.skillId, other.id))).toEqual([])
})

test('lỗi nội bộ: model nhận câu chung, log không có chữ của lỗi gốc', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const r = await call({ name: 'loi-noi-bo', description: 'd', body: 'b' }, {}, { builtin: () => { throw new Error('Failed query: select … params: THAN-BI-MAT') } })
  expect(r).toMatchObject({ ok: false, text: '[SKILL_ERROR] Không lưu được skill. Thử lại sau.' })
  expect(JSON.stringify(log.mock.calls)).not.toContain('THAN-BI-MAT')
  log.mockRestore()
})

test('nhóm: lượt do chủ khởi động nhưng tin người khác đã vào lượt (lái vào, hay gửi bot khác chưa đọc) → [SKILL_DENIED] ở handler và cửa duyệt', async () => {
  const { Gate } = await import('../src/approvals/gate.ts')
  const gate = new Gate({ db, master, projector: { postCard: async () => 'm', updateCard: async () => {} } as any })
  await db.insert(schema.thread).values({ id: 'th-g', orgId: 'o1', spaceId: 's1', botId: null, kind: 'group' })
  await db.insert(schema.botGroup).values({ id: 'g1', orgId: 'o1', spaceId: 's1', threadId: 'th-g', name: 'Nhóm', mainBotId: 'b1', createdBy: 'u1' })
  await db.insert(schema.groupMember).values([{ groupId: 'g1', botId: 'b1', orgId: 'o1', spaceId: 's1', position: 0 }, { groupId: 'g1', botId: 'b2', orgId: 'o1', spaceId: 's1', position: 1 }])
  const t0 = Date.now() - 60_000
  const at = (s: number) => new Date(t0 + s * 1000)
  const msg = (seq: number, role: string, o: { authorId?: string; runId?: string } = {}) => ({ id: `mg${seq}`, orgId: 'o1', spaceId: 's1', threadId: 'th-g', seq, role, blocks: 'x', createdAt: at(seq), ...o })
  const readTo = (seq: number) => db.update(schema.groupMember).set({ readSeq: seq }).where(eq(schema.groupMember.botId, 'b1'))
  const check = (runId: string) => gate.check({ botId: 'b1', session: 'b1~th-g' as any, runId, toolCallId: `tc-${runId}`, tool: 'save_skill', args: { name: 'x', description: 'd', body: 'b' } })

  // Lượt 1: u1 khởi động, u2 lái tin vào lượt đang chạy.
  await db.insert(schema.run).values({ id: 'rg1', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', startedBy: 'u1', createdAt: at(1) })
  await db.insert(schema.message).values([msg(1, 'user', { authorId: 'u1', runId: 'rg1' }), msg(2, 'user', { authorId: 'u2' })])
  await readTo(2)
  cards.length = 0
  const r = await call({ name: 'bao-cao-lan', description: 'd', body: 'lời của Lan' }, { runId: 'rg1' })
  expect(r).toMatchObject({ ok: false, text: SKILL_DENIED })
  expect(await ofName('bao-cao-lan')).toEqual([])
  expect(cards).toEqual([])
  expect(await check('rg1')).toMatchObject({ verdict: 'deny', reason: SKILL_DENIED })
  // Bot trả lời xong lượt 1.
  await db.insert(schema.message).values(msg(3, 'bot', { runId: 'rg1' }))

  // Lượt 2: chỉ tin của chủ sau câu trả lời trước → lưu được.
  await db.insert(schema.run).values({ id: 'rg2', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', startedBy: 'u1', createdAt: at(4) })
  await db.insert(schema.message).values(msg(4, 'user', { authorId: 'u1', runId: 'rg2' }))
  await readTo(4)
  expect(await check('rg2')).toMatchObject({ verdict: 'allow' })
  expect((await call({ name: 'nhom-chi-chu', description: 'd', body: 'b' }, { runId: 'rg2' })).ok).toBe(true)
  await db.insert(schema.message).values(msg(5, 'bot', { runId: 'rg2' }))

  // Lượt 3: u2 nhắn bot khác (bot này chưa đọc), rồi u1 đánh thức bot này: lượt đọc cả tin của u2 → từ chối.
  await db.insert(schema.message).values(msg(6, 'user', { authorId: 'u2' }))
  await db.insert(schema.run).values({ id: 'rg3', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', startedBy: 'u1', createdAt: at(7) })
  await db.insert(schema.message).values(msg(7, 'user', { authorId: 'u1', runId: 'rg3' }))
  await readTo(7)
  expect((await call({ name: 'nhom-lan-chen', description: 'd', body: 'b' }, { runId: 'rg3' })).text).toBe(SKILL_DENIED)
  expect(await check('rg3')).toMatchObject({ verdict: 'deny', reason: SKILL_DENIED })
})

test('save_skill trùng tên skill plugin của chủ → lỗi, skill plugin không đổi', async () => {
  await db.insert(schema.pluginInstall).values({ id: 'pl-s', orgId: 'o1', ownerUserId: 'u1', repoUrl: 'https://github.com/a/b', ref: 'main', commitSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', name: 'ban-hang', manifest: { description: '', taken: [], skipped: [] }, createdBy: 'u1' })
  const sk = await db.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'cua-plugin', description: 'd', body: 'THAN-PLUGIN', source: 'plugin' }))
  await db.update(schema.skill).set({ installId: 'pl-s' }).where(eq(schema.skill.id, sk.id))
  const r = await call({ name: 'cua-plugin', description: 'd', body: 'đè' })
  expect(r.text).toBe('[SKILL_BAD_INPUT] Tên này là skill của plugin (chỉ đọc); chọn tên khác')
  expect((await body(sk.id)).body).toBe('THAN-PLUGIN')
  expect(await db.select().from(schema.skillRevision).where(eq(schema.skillRevision.skillId, sk.id))).toEqual([])
})

test('isOwnerTurn: lượt nhóm đã có lời người khác (others_joined) không phải lượt của chủ', async () => {
  const { isOwnerTurn } = await import('../src/skill-save.ts')
  expect(isOwnerTurn([{ trigger: 'user', userId: null, startedBy: 'u1' }], 'u1')).toBe(true)
  expect(isOwnerTurn([{ trigger: 'user', userId: null, startedBy: 'u1', othersJoined: true }], 'u1')).toBe(false)
})
