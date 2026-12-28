import { PLUGIN_READ_ONLY, readSkill, resolveBotCapabilities, saveSkill, schema, setSkillScope, SKILL_LIMITS, SkillInputError, type Db, type SkillSource } from '@aris/db'
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { Hono } from 'hono'
import type { BridgeCall, BridgeResult } from './computers/bridge-calls.ts'
import { HandError } from './computers/hub.ts'
import { versionBot, versionSkill } from './bot-versions.ts'
import { BUILTIN_SKILLS } from './skills-builtin/index.ts'
import type { TestSession, TestSessions } from './bot-test/spec-source.ts'
import { canonicalGithubUrl, fetchGithubSkill, GITHUB_ERRORS, GITHUB_NET, githubCap, parseGithubUrl, type GithubNet } from './skill-github.ts'

export interface BotSkill { name: string; description: string; body: string }
export type SkillCall = Omit<BridgeCall, 'tool'> & { tool: 'skills.list' | 'skills.read' }
export const isSkillCall = (tool: string): tool is SkillCall['tool'] => tool === 'skills.list' || tool === 'skills.read'

export interface EffectiveSkill { id: string; name: string; description: string; source: SkillSource | 'builtin' }

/** Skill bot dùng được: một nguồn duy nhất là resolveBotCapabilities (công ty, cá nhân, gán, bắt buộc, công tắc, Office). Bot đã xoá: NOT_FOUND. */
export async function effectiveSkillsForBot(db: Db, botId: string): Promise<EffectiveSkill[]> {
  const cap = await resolveBotCapabilities(db, { botId, personId: null, builtins: BUILTIN_SKILLS })
  if (!cap) throw new HandError('NOT_FOUND', 'không có bot')
  return cap.skills.map((s) => ({ id: s.id, name: s.name, description: s.description, source: s.source }))
}

/** Các space mà đổi một skill có thể làm đổi danh mục của bot: phạm vi (all_spaces → mọi space của chủ) và space của bot được gán. */
export async function skillSpaces(db: Db, skillId: string): Promise<string[]> {
  const [s] = await db.select().from(schema.skill).where(eq(schema.skill.id, skillId))
  if (!s) return []
  // Skill công ty: mọi space của công ty (phạm vi phòng ban đi theo chủ bot nên không suy ra space hẹp hơn).
  if (s.ownerKind === 'org') return (await db.select({ id: schema.space.id }).from(schema.space).where(eq(schema.space.orgId, s.orgId))).map((r) => r.id).sort()
  const out = new Set<string>(s.spaceId ? [s.spaceId] : [])
  for (const r of await db.select({ spaceId: schema.skillSpace.spaceId }).from(schema.skillSpace).where(eq(schema.skillSpace.skillId, s.id))) out.add(r.spaceId)
  if (s.allSpaces) for (const r of await db.select({ spaceId: schema.spaceMember.spaceId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.userId, s.ownerUserId), eq(schema.spaceMember.orgId, s.orgId)))) out.add(r.spaceId)
  for (const r of await db.select({ spaceId: schema.bot.spaceId }).from(schema.skillBot).innerJoin(schema.bot, eq(schema.bot.id, schema.skillBot.botId)).where(eq(schema.skillBot.skillId, s.id))) out.add(r.spaceId)
  return [...out].sort()
}

/** Các skill bot dùng được, kèm thân đã giải mã. */
export async function skillsForBot(db: Db, master: Buffer, botId: string): Promise<BotSkill[]> {
  const out: BotSkill[] = []
  for (const s of await effectiveSkillsForBot(db, botId)) {
    const body = s.source === 'builtin' ? BUILTIN_SKILLS.find((x) => x.name === s.name)?.body : (await db.transaction((tx) => readSkill(tx, master, { id: s.id })))?.body
    if (body !== undefined) out.push({ name: s.name, description: s.description, body })
  }
  return out
}

/** Skill của phiên chạy thử (NC16): cùng một nguồn resolveBotCapabilities nhưng skill gán và công tắc "chỉ skill được gán" lấy từ spec của nháp. */
async function testSkills(db: Db, botId: string, ts: TestSession): Promise<EffectiveSkill[]> {
  const cap = await resolveBotCapabilities(db, { botId, personId: null, builtins: BUILTIN_SKILLS, override: { skillsOnly: ts.spec.skillsOnlyAssigned, skillIds: ts.spec.skills.map((s) => s.skillId) } })
  if (!cap) throw new HandError('NOT_FOUND', 'không có bot')
  // Bản đè trong nháp đổi cả mô tả (và tên) trong danh mục, như skills.read.
  return cap.skills.map((s) => { const o = ts.skillOverrides[s.id]; return { id: s.id, name: o?.name ?? s.name, description: o?.description ?? s.description, source: s.source } })
}

/** Bridge-call của provider skill trong runner: chỉ cho bot thuộc space của runner. */
export async function handleSkillCall(d: { db: Db; master: Buffer; tests?: Pick<TestSessions, 'get'> }, scope: string, m: SkillCall): Promise<BridgeResult> {
  try {
    const [b] = await d.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
    if (!b || `space:${b.spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
    const ts = m.session ? await d.tests?.get(m.session) ?? null : null
    const list = ts ? await testSkills(d.db, m.botId, ts) : await effectiveSkillsForBot(d.db, m.botId)
    if (m.tool === 'skills.list') return { type: 'computer.result', callId: m.callId, ok: true, text: JSON.stringify(list.map(({ name, description }) => ({ name, description }))) }
    const hit = list.find((s) => s.name === m.args?.name)
    // Phiên thử: skill có bản đè trong nháp thì đọc bản đè (tên, mô tả cũng theo bản đè).
    const over = hit && ts ? ts.skillOverrides[hit.id] : undefined
    const body = !hit ? undefined : over ? over.body : hit.source === 'builtin' ? BUILTIN_SKILLS.find((x) => x.name === hit.name)?.body : (await d.db.transaction((tx) => readSkill(tx, d.master, { id: hit.id })))?.body
    if (!hit || body === undefined) throw new HandError('NOT_FOUND', `không có skill ${String(m.args?.name)}`)
    return { type: 'computer.result', callId: m.callId, ok: true, text: JSON.stringify({ name: hit.name, description: over ? over.description : hit.description, body }) }
  } catch (e) {
    const code = e instanceof HandError ? e.code : 'INTERNAL'
    return { type: 'computer.result', callId: m.callId, ok: false, text: `[${code}] ${(e as Error).message}` }
  }
}

/** Tên chưa dùng trong skill (chưa lưu trữ) của người dùng: thêm hậu tố -2, -3… */
export async function freeName(db: Db, ownerUserId: string, name: string, exceptId?: string): Promise<string | null> {
  const taken = async (n: string) => (await db.select({ id: schema.skill.id }).from(schema.skill).where(and(
    eq(schema.skill.ownerUserId, ownerUserId), eq(schema.skill.ownerKind, 'user'), eq(schema.skill.name, n), isNull(schema.skill.archivedAt), ...(exceptId ? [ne(schema.skill.id, exceptId)] : []),
  ))).length > 0
  if (!(await taken(name))) return null
  for (let i = 2; ; i++) {
    const n = `${name.slice(0, SKILL_LIMITS.name - String(i).length - 1)}-${i}`
    if (!(await taken(n))) return n
  }
}

/** Lỗi DB chở câu truy vấn và tham số (tên, mô tả skill): log chỉ ghi mã lỗi hay tên lỗi. */
export const errCode = (e: unknown) => (e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code ?? (e as Error).name ?? 'Error'

/** Lỗi khi ghi skill: lỗi đầu vào thì đưa câu cho người dùng; lỗi DB chở câu truy vấn và tham số nên chỉ log mã, trả câu chung. */
function saveError(e: unknown): HandError {
  if (e instanceof HandError) return e
  if (e instanceof SkillInputError) return new HandError('BAD_PARAMS', e.message)
  console.error('[skills.save]', errCode(e))
  return new HandError('INTERNAL', 'Không lưu được skill')
}

/** Tên skill có sẵn (Office): skill của người dùng trùng tên sẽ che mất skill đã chỉnh cho aris, nên không cho đặt. */
export const isBuiltinSkill = (name: string) => BUILTIN_SKILLS.some((b) => b.name === name)
const isBuiltin = isBuiltinSkill
const BUILTIN_TAKEN = 'Tên trùng skill có sẵn, chọn tên khác'

export const nameTaken = (name: string, suggestion: string) => new HandError('BAD_PARAMS', `đã có skill tên "${name}"; đổi tên, ví dụ "${suggestion}"`)

/**
 * Route nội bộ cho Cài đặt → Skills. API đã kiểm quyền; runtime chỉ cho chủ skill sửa.
 * Mọi đọc/ghi skill ở đây đi bằng db hệ thống: RLS `skill_tenant` (0025, cả skill_space/skill_revision) khoá theo space gốc của skill,
 * nên skill có hiệu lực ở space khác không đọc được qua đường tenant. Đừng chuyển các đường này sang withTenant khi chưa đổi chính sách đó.
 */
export function skillRoutes(d: { db: Db; master: Buffer; changed(spaceId: string): void; /** mạng tải SKILL.md từ GitHub (test thay DNS, CA, địa chỉ gốc) */ githubNet?: () => GithubNet }): Hono {
  const app = new Hono()
  const cap = githubCap(4)
  app.onError((e, c) => {
    const code = e instanceof HandError ? e.code : 'INTERNAL'
    const status = code === 'NOT_FOUND' ? 404 : code === 'DENIED' ? 403 : code === 'BAD_PARAMS' ? 400 : code === 'CONFLICT' ? 409 : 500
    return c.json({ code, message: e.message }, status)
  })
  const owned = async (id: string, userId: string | undefined) => {
    const [s] = await d.db.select().from(schema.skill).where(and(eq(schema.skill.id, id), isNull(schema.skill.archivedAt)))
    if (!s) throw new HandError('NOT_FOUND', 'không có skill')
    // Skill công ty: kể cả tác giả cũng không sửa ở đường cá nhân (chỉ quản trị, qua /admin).
    if (s.ownerKind !== 'user' || !s.spaceId) throw new HandError('DENIED', 'skill công ty chỉ quản trị công ty sửa')
    if (s.ownerUserId !== userId) throw new HandError('DENIED', 'chỉ chủ skill được sửa')
    // Skill của bản cài plugin chỉ đọc: muốn sửa thì Nhân bản (plugins.cloneSkill).
    if (s.installId) throw new HandError('DENIED', PLUGIN_READ_ONLY)
    return { ...s, spaceId: s.spaceId }
  }
  const botsOf = async (ids: string[]) => {
    const rows = ids.length ? await d.db.select().from(schema.skillBot).where(inArray(schema.skillBot.skillId, ids)) : []
    return (id: string) => rows.filter((r) => r.skillId === id).map((r) => r.botId).sort()
  }
  /** Phạm vi đang có hiệu lực: hàng skill_space ở space chủ còn là thành viên (space đã rời không trả về). */
  const spacesOf = async (ids: string[], ownerUserId: string) => {
    const rows = ids.length ? await d.db.select({ skillId: schema.skillSpace.skillId, spaceId: schema.skillSpace.spaceId }).from(schema.skillSpace)
      .innerJoin(schema.spaceMember, and(eq(schema.spaceMember.spaceId, schema.skillSpace.spaceId), eq(schema.spaceMember.userId, ownerUserId)))
      .where(inArray(schema.skillSpace.skillId, ids)) : []
    return (id: string) => rows.filter((r) => r.skillId === id).map((r) => r.spaceId).sort()
  }
  /** Báo mọi space bị ảnh hưởng: trước và sau khi đổi. */
  const notify = (...sets: string[][]) => { for (const sp of new Set(sets.flat())) d.changed(sp) }
  /** Bot gán được khi space của bot nằm trong phạm vi skill (all_spaces: chủ là thành viên space đó). */
  const assertBotInScope = async (s: { id: string; orgId: string; ownerUserId: string; allSpaces: boolean }, botId: string) => {
    const [bot] = await d.db.select().from(schema.bot).where(eq(schema.bot.id, botId))
    if (!bot || bot.orgId !== s.orgId) throw new HandError('BAD_PARAMS', 'không có bot')
    const [m] = await d.db.select().from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, bot.spaceId), eq(schema.spaceMember.userId, s.ownerUserId)))
    const [row] = await d.db.select().from(schema.skillSpace).where(and(eq(schema.skillSpace.skillId, s.id), eq(schema.skillSpace.spaceId, bot.spaceId)))
    if (!m || !(s.allSpaces || row)) throw new HandError('BAD_PARAMS', 'chỉ gán được bot trong các space skill có hiệu lực')
    return bot
  }

  app.get('/', async (c) => {
    const userId = c.req.query('userId') ?? '', orgId = c.req.query('orgId') ?? ''
    const sk = schema.skill
    const rows = await d.db.select({ id: sk.id, name: sk.name, description: sk.description, source: sk.source, sourceUrl: sk.sourceUrl, allSpaces: sk.allSpaces, installId: sk.installId, createdAt: sk.createdAt, updatedAt: sk.updatedAt })
      .from(sk).where(and(eq(sk.ownerUserId, userId), eq(sk.orgId, orgId), eq(sk.ownerKind, 'user'), isNull(sk.archivedAt))).orderBy(asc(sk.name))
    const bots = await botsOf(rows.map((r) => r.id)), spaces = await spacesOf(rows.map((r) => r.id), userId)
    return c.json({ skills: rows.map(({ sourceUrl, ...r }) => ({ ...r, ...(sourceUrl ? { sourceUrl } : {}), spaceIds: spaces(r.id), bots: bots(r.id) })) })
  })
  /** Skill Office có sẵn, để trang Skills xem (không nằm trong skills.list). */
  app.get('/builtin', (c) => c.json({ skills: BUILTIN_SKILLS }))
  /** Danh mục skill bot đang thấy (bảng chọn `/`); API đã kiểm người gọi nhắn được bot. */
  app.get('/bots/:botId', async (c) => {
    const list = await effectiveSkillsForBot(d.db, c.req.param('botId'))
    return c.json({ skills: list.map(({ name, description, source }) => ({ name, description, source })) })
  })
  /** Xem trước skill từ GitHub: chỉ đọc SKILL.md, chưa lưu gì. Lỗi là câu tiếng Việt cho người dùng (400). */
  app.post('/github/preview', async (c) => {
    const b = await c.req.json() as { url?: string }
    const got = await cap(() => fetchGithubSkill(String(b.url ?? ''), d.githubNet?.() ?? GITHUB_NET, c.req.raw.signal))
    if (!isBuiltin(got.name)) return c.json(got)
    // Skill gốc của bộ Office (dsh-skill-office) trùng tên skill có sẵn: đề xuất tên khác thay vì lặng lẽ thay skill đã chỉnh cho aris.
    const name = `${got.name.slice(0, SKILL_LIMITS.name - '-github'.length)}-github`
    const note = `Tên "${got.name}" trùng skill có sẵn của aris, đã đổi thành "${name}".`
    return c.json({ ...got, name, note: got.note ? `${got.note} ${note}` : note })
  })
  /** Tạo skill viết tay; space gốc (khoá mã hoá) là space đầu tiên được chọn, không chọn space nào thì space cá nhân. */
  app.post('/', async (c) => {
    const b = await c.req.json() as { userId?: string; orgId?: string; name: string; description: string; body: string; allSpaces: boolean; spaceIds: string[]; botIds: string[]; source?: 'manual' | 'github'; sourceUrl?: string }
    if (!b.userId || !b.orgId) throw new HandError('BAD_PARAMS', 'thiếu người dùng')
    const source = b.source === 'github' ? 'github' : 'manual'
    const gh = source === 'github' ? parseGithubUrl(b.sourceUrl ?? '') : null
    if (source === 'github' && !gh) throw new HandError('BAD_PARAMS', GITHUB_ERRORS.url)
    const mine = await d.db.select({ spaceId: schema.spaceMember.spaceId, personal: schema.space.isPersonal, owner: schema.space.ownerId, name: schema.space.name })
      .from(schema.spaceMember).innerJoin(schema.space, eq(schema.space.id, schema.spaceMember.spaceId))
      .where(and(eq(schema.spaceMember.userId, b.userId), eq(schema.spaceMember.orgId, b.orgId)))
    const spaceIds = [...new Set(b.spaceIds ?? [])]
    if (spaceIds.some((x) => !mine.some((m) => m.spaceId === x))) throw new HandError('BAD_PARAMS', 'chỉ chọn được space bạn đang là thành viên')
    if (!b.allSpaces && !spaceIds.length) throw new HandError('BAD_PARAMS', 'chọn ít nhất một space skill có hiệu lực')
    const origin = spaceIds[0] ?? (mine.find((m) => m.personal && m.owner === b.userId) ?? [...mine].sort((x, y) => x.name.localeCompare(y.name))[0])?.spaceId
    if (!origin) throw new HandError('BAD_PARAMS', 'bạn chưa ở space nào')
    const name = b.name?.trim() ?? ''
    if (isBuiltin(name)) throw new HandError('CONFLICT', BUILTIN_TAKEN)
    if (await freeName(d.db, b.userId, name)) throw new HandError('CONFLICT', 'Bạn đã có skill tên này')
    const reach = new Set(b.allSpaces ? mine.map((m) => m.spaceId) : [origin, ...spaceIds])
    const botIds = [...new Set(b.botIds ?? [])]
    const bots = botIds.length ? await d.db.select().from(schema.bot).where(inArray(schema.bot.id, botIds)) : []
    if (bots.length !== botIds.length || bots.some((x) => x.orgId !== b.orgId || !reach.has(x.spaceId))) throw new HandError('BAD_PARAMS', 'chỉ gán được bot trong các space skill có hiệu lực')
    let id: string
    try {
      id = await d.db.transaction(async (tx) => {
        const r = await saveSkill(tx, d.master, {
          spaceId: origin, ownerUserId: b.userId!, name, description: b.description ?? '', body: b.body ?? '', source, scope: { allSpaces: !!b.allSpaces, spaceIds },
          ...(gh ? { sourceUrl: canonicalGithubUrl(gh) } : {}),
        })
        if (bots.length) await tx.insert(schema.skillBot).values(bots.map((x) => ({ skillId: r.id, botId: x.id, orgId: x.orgId })))
        return r.id
      })
    } catch (e) {
      if ((e as { cause?: { code?: string } }).cause?.code === '23505' || (e as { code?: string }).code === '23505') throw new HandError('CONFLICT', 'Bạn đã có skill tên này')
      throw saveError(e)
    }
    notify(await skillSpaces(d.db, id))
    for (const x of bots) await versionBot(d, { botId: x.id, by: `user:${b.userId}`, source: 'panel' })
    return c.json({ id })
  })
  app.get('/:id', async (c) => {
    const s = await owned(c.req.param('id'), c.req.query('userId'))
    const full = await d.db.transaction((tx) => readSkill(tx, d.master, { id: s.id }))
    return c.json({
      id: s.id, name: s.name, description: s.description, source: s.source, ...(s.sourceUrl ? { sourceUrl: s.sourceUrl } : {}), body: full!.body,
      allSpaces: s.allSpaces, spaceIds: (await spacesOf([s.id], s.ownerUserId))(s.id), updatedAt: s.updatedAt, bots: (await botsOf([s.id]))(s.id),
    })
  })
  app.patch('/:id', async (c) => {
    const b = await c.req.json() as { userId?: string; name?: string; description?: string; body?: string; allSpaces?: boolean; spaceIds?: string[] }
    const s = await owned(c.req.param('id'), b.userId)
    const before = await skillSpaces(d.db, s.id)
    const name = b.name?.trim() || s.name
    if (name !== s.name && isBuiltin(name)) throw new HandError('CONFLICT', BUILTIN_TAKEN)
    const other = name === s.name ? null : await freeName(d.db, s.ownerUserId, name, s.id)
    if (other) throw nameTaken(name, other)
    const content = b.name !== undefined || b.description !== undefined || b.body !== undefined
    try {
      await d.db.transaction(async (tx) => {
        if (content) {
          const body = b.body ?? (await readSkill(tx, d.master, { id: s.id }))!.body
          await saveSkill(tx, d.master, { id: s.id, spaceId: s.spaceId, ownerUserId: s.ownerUserId, name, description: b.description ?? s.description, body, source: s.source as SkillSource })
        }
        if (b.allSpaces !== undefined || b.spaceIds !== undefined) {
          const cur = b.spaceIds ?? (await tx.select({ spaceId: schema.skillSpace.spaceId }).from(schema.skillSpace).where(eq(schema.skillSpace.skillId, s.id))).map((r) => r.spaceId)
          await setSkillScope(tx, { id: s.id, allSpaces: b.allSpaces ?? s.allSpaces, spaceIds: cur })
        }
      })
    } catch (e) { throw saveError(e) }
    notify(before, await skillSpaces(d.db, s.id))
    await versionSkill(d, { skillId: s.id, by: `user:${b.userId}` })
    return c.json({ ok: true })
  })
  app.delete('/:id', async (c) => {
    const s = await owned(c.req.param('id'), c.req.query('userId'))
    const before = await skillSpaces(d.db, s.id)
    await d.db.update(schema.skill).set({ archivedAt: new Date() }).where(eq(schema.skill.id, s.id))
    notify(before)
    // Skill lưu trữ rồi không còn trong cấu hình bot (hàng skill_bot vẫn còn): mỗi bot đang gán ra một bản `skill`, tránh drift.
    await versionSkill(d, { skillId: s.id, by: `user:${s.ownerUserId}` })
    return c.json({ ok: true })
  })
  app.post('/:id/bots', async (c) => {
    const b = await c.req.json() as { userId?: string; botId: string }
    const s = await owned(c.req.param('id'), b.userId)
    const bot = await assertBotInScope(s, b.botId)
    await d.db.insert(schema.skillBot).values({ skillId: s.id, botId: bot.id, orgId: s.orgId }).onConflictDoNothing()
    d.changed(bot.spaceId)
    await versionBot(d, { botId: bot.id, by: `user:${b.userId}`, source: 'panel' })
    return c.json({ ok: true })
  })
  app.delete('/:id/bots/:botId', async (c) => {
    const s = await owned(c.req.param('id'), c.req.query('userId'))
    const [bot] = await d.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, c.req.param('botId')))
    await d.db.delete(schema.skillBot).where(and(eq(schema.skillBot.skillId, s.id), eq(schema.skillBot.botId, c.req.param('botId'))))
    d.changed(bot?.spaceId ?? s.spaceId)
    if (bot) await versionBot(d, { botId: c.req.param('botId'), by: `user:${s.ownerUserId}`, source: 'panel' })
    return c.json({ ok: true })
  })
  return app
}
