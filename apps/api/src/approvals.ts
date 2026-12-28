import { ORPCError } from '@orpc/server'
import { and, asc, eq, inArray, isNull, ne, or } from 'drizzle-orm'
import { delegateOf, listDecisions, revokeDelegate, setDelegate, MODE_ORDER, schema, secretValuesForBot, withTenant, type DecisionVerdict, type Mode, type Tenant } from '@aris/db'
import { opTitle, parseUseToolKey, redactKeys } from '@aris/contracts'
import type { AppDeps } from './app.ts'
import { RuntimeError } from './runtime-client.ts'
import { versioned } from './bot-versions.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string }
type RuleRow = typeof schema.approvalRule.$inferSelect

/** Bot (RLS lọc theo space của người dùng), quyền control trên bot và quyền quản trị space. */
export async function botOf(context: Ctx, botId: string) {
  const [b] = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select().from(schema.bot).where(eq(schema.bot.id, botId)))
  if (!b) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
  const { admin } = await spaceOf(context, b.spaceId)
  return { bot: b, admin, control: admin || b.ownerId === context.user.id }
}

export async function spaceOf(context: Ctx, spaceId: string) {
  const sys = context.deps.systemDb
  const [m] = await sys.select().from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, context.user.id)))
  const [sp] = m ? await sys.select().from(schema.space).where(eq(schema.space.id, spaceId)) : []
  if (!m || !sp || sp.orgId !== context.orgId) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy space' })
  return { space: sp, admin: m.role === 'owner' || m.role === 'admin' }
}

export async function minOf(context: Ctx, spaceId: string): Promise<Mode> {
  const [p] = await context.deps.systemDb.select().from(schema.spaceApprovalPolicy).where(eq(schema.spaceApprovalPolicy.spaceId, spaceId))
  return (p?.minMode ?? 'never') as Mode
}

function deny(message: string): never {
  throw new ORPCError('FORBIDDEN', { message })
}

/** Lỗi route nội bộ của runtime thành lỗi RPC. */
export function fromRuntime(e: unknown): never {
  if (e instanceof RuntimeError) {
    const code = e.status === 403 ? 'FORBIDDEN' : e.status === 404 ? 'NOT_FOUND' : e.status === 400 ? 'BAD_REQUEST' : e.status === 409 ? 'CONFLICT' : 'INTERNAL_SERVER_ERROR'
    throw new ORPCError(code, { message: e.status === 404 ? 'Thẻ không còn chờ' : e.message })
  }
  throw e
}

async function viewRules(context: Ctx, rows: RuleRow[], can: { bot: boolean; space: boolean }) {
  // "Luôn cho phép" của use_tool lưu `<connectorId>:<thao tác>`: đọc thành "<nguồn> · <thao tác>" theo nguồn của tổ chức.
  // Kết nối riêng (R14) lưu thêm `@<người sở hữu>`: thêm "kết nối riêng của <tên>".
  const keys = rows.flatMap((r) => (r.tool === 'use_tool' && r.pattern ? [parseUseToolKey(r.pattern)] : [])).filter((k) => !!k)
  const ids = [...new Set([...rows.map((r) => r.createdBy), ...keys.flatMap((k) => (k.owner ? [k.owner] : []))])]
  const users = ids.length ? await context.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, ids)) : []
  const cids = [...new Set(keys.map((k) => k.connectorId))]
  const connectors = cids.length ? await context.deps.systemDb.select({ id: schema.connector.id, kind: schema.connector.kind, label: schema.connector.label }).from(schema.connector)
    .where(and(eq(schema.connector.orgId, context.orgId), inArray(schema.connector.id, cids))) : []
  const labelOf = (r: RuleRow) => {
    const k = r.tool === 'use_tool' && r.pattern ? parseUseToolKey(r.pattern) : null
    const c = k && connectors.find((x) => x.id === k.connectorId)
    if (!c) return {}
    const owner = k.owner ? ` · kết nối riêng của ${users.find((u) => u.id === k.owner)?.name || 'một thành viên'}` : ''
    return { patternLabel: `${c.label} · ${opTitle(c.kind, k.op)}${owner}` }
  }
  return rows.map((r) => ({
    ...labelOf(r),
    id: r.id, effect: r.effect as 'allow' | 'block', tool: r.tool, pattern: r.pattern, scope: (r.botId ? 'bot' : 'space') as 'bot' | 'space',
    createdBy: r.createdBy, createdByName: users.find((u) => u.id === r.createdBy)?.name ?? '', createdAt: r.createdAt,
    // Luật của bot do chính người xem đặt ("Luôn cho phép" trên kết nối riêng của họ): họ tự xoá được.
    canRemove: r.botId ? can.bot || r.createdBy === context.user.id : can.space,
  }))
}

export async function approvalsGet(context: Ctx, botId: string) {
  const a = await botOf(context, botId)
  const { space } = await spaceOf(context, a.bot.spaceId)
  return { mode: a.bot.approvalMode as Mode, spaceMin: await minOf(context, space.id), spaceId: space.id, spaceName: space.name, canEdit: a.control, canEditSpace: a.admin }
}

/** Đổi chế độ bot: cần control và không lỏng hơn mức tối thiểu của space. */
export async function setMode(context: Ctx, botId: string, mode: Mode) {
  const a = await botOf(context, botId)
  if (!a.control) deny('Cần là chủ bot hoặc quản trị space để đổi chế độ duyệt')
  const min = await minOf(context, a.bot.spaceId)
  if (MODE_ORDER[mode] < MODE_ORDER[min]) deny('Space đặt mức tối thiểu chặt hơn chế độ này')
  await context.deps.systemDb.update(schema.bot).set({ approvalMode: mode }).where(eq(schema.bot.id, botId))
  await versioned(context, botId)
  return { mode }
}

/** `o.personOnly`: trả lời tới từ kênh Slack/Lark (chế độ Thành viên) — runtime chỉ nhận người của thread nơi thẻ hiện. */
export async function answerApproval(context: Ctx, input: { botId: string; cardId: string; decision: 'once' | 'always' | 'deny' | 'here' | 'routine'; pattern?: string; edited?: string; note?: string }, o: { personOnly?: boolean } = {}) {
  await botOf(context, input.botId)
  // Runtime đối chiếu botId với bot của thẻ và kiểm quyền theo thread thật: người của thread riêng cũng duyệt được một lần hay từ chối.
  await context.deps.runtime.internal('approvals/answer', { botId: input.botId, cardId: input.cardId, userId: context.user.id, decision: input.decision, pattern: input.pattern, ...(input.edited === undefined ? {} : { edited: input.edited }), ...(input.note === undefined ? {} : { note: input.note }), ...(o.personOnly ? { personOnly: true } : {}) }).catch(fromRuntime)
  return { ok: true as const }
}

/** Gửi thẻ `request_approval` cho người được nêu: runtime kiểm người bấm là người của cuộc chat. */
export async function forwardApproval(context: Ctx, input: { botId: string; cardId: string }) {
  await botOf(context, input.botId)
  await context.deps.runtime.internal('approvals/forward', { botId: input.botId, cardId: input.cardId, userId: context.user.id }).catch(fromRuntime)
  return { ok: true as const }
}

async function delegateView(context: Ctx, spaceId: string) {
  const d = await context.deps.systemDb.transaction((tx) => delegateOf(tx, { spaceId, fromUserId: context.user.id }))
  if (!d) return null
  const [u] = await context.deps.systemDb.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, d.toUserId))
  return { toUserId: d.toUserId, toName: u?.name ?? '', awayFrom: d.awayFrom, awayUntil: d.awayUntil, onReminder: d.onReminder, includeCritical: d.includeCritical }
}
const othersIn = (context: Ctx, spaceId: string) => context.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.spaceMember)
  .innerJoin(schema.user, eq(schema.user.id, schema.spaceMember.userId)).where(and(eq(schema.spaceMember.spaceId, spaceId), ne(schema.spaceMember.userId, context.user.id))).orderBy(asc(schema.user.name))

/** Uỷ quyền luôn là của chính người gọi: không có tham số "người giao". */
export async function delegateGet(context: Ctx, spaceId: string) {
  await spaceOf(context, spaceId)
  return { delegate: await delegateView(context, spaceId), members: await othersIn(context, spaceId) }
}
export async function delegateSet(context: Ctx, input: { spaceId: string; toUserId: string; awayFrom?: string | null; awayUntil?: string | null; onReminder: boolean; includeCritical: boolean }) {
  const { space } = await spaceOf(context, input.spaceId)
  if (!(await othersIn(context, space.id)).some((m) => m.id === input.toUserId)) throw new ORPCError('BAD_REQUEST', { message: 'Người duyệt thay phải là người khác trong space' })
  await context.deps.systemDb.transaction((tx) => setDelegate(tx, { orgId: space.orgId, spaceId: space.id, fromUserId: context.user.id, toUserId: input.toUserId, awayFrom: input.awayFrom ?? null, awayUntil: input.awayUntil ?? null, onReminder: input.onReminder, includeCritical: input.includeCritical }))
  return { delegate: (await delegateView(context, space.id))! }
}
export async function delegateRemove(context: Ctx, spaceId: string) {
  await spaceOf(context, spaceId)
  await context.deps.systemDb.transaction((tx) => revokeDelegate(tx, { spaceId, fromUserId: context.user.id }))
  return { ok: true as const }
}

/** Thẻ xin bí mật: kiểm bot thuộc tổ chức, runtime kiểm quyền trả lời và lưu. Không log giá trị. */
export async function provideSecret(context: Ctx, input: { botId: string; cardId: string; save: boolean; values: Record<string, unknown> }) {
  await botOf(context, input.botId)
  await context.deps.runtime.internal('secrets/provide', { cardId: input.cardId, userId: context.user.id, values: input.values, save: input.save }).catch(fromRuntime)
  return { ok: true as const }
}
export async function declineSecret(context: Ctx, input: { botId: string; cardId: string }) {
  await botOf(context, input.botId)
  await context.deps.runtime.internal('secrets/decline', { cardId: input.cardId, userId: context.user.id }).catch(fromRuntime)
  return { ok: true as const }
}

export async function answerHuman(context: Ctx, input: { botId: string; cardId: string; answer: string | string[] }, o: { personOnly?: boolean } = {}) {
  await botOf(context, input.botId)
  // botId để runtime so với bot của thẻ (thẻ của bot khác thì từ chối).
  await context.deps.runtime.internal('human/answer', { botId: input.botId, cardId: input.cardId, userId: context.user.id, answer: input.answer, ...(o.personOnly ? { personOnly: true } : {}) }).catch(fromRuntime)
  return { ok: true as const }
}

/** Luật của bot kèm luật space, hoặc chỉ luật space. */
export async function listRulesOf(context: Ctx, input: { botId?: string; spaceId?: string }) {
  const r = schema.approvalRule
  if (input.botId) {
    const a = await botOf(context, input.botId)
    const rows = await context.deps.systemDb.select().from(r).where(and(eq(r.spaceId, a.bot.spaceId), or(eq(r.botId, a.bot.id), isNull(r.botId)))).orderBy(r.createdAt)
    rows.sort((x, y) => Number(!x.botId) - Number(!y.botId))
    return { canEdit: a.control, rules: await viewRules(context, rows, { bot: a.control, space: false }) }
  }
  const s = await spaceOf(context, input.spaceId!)
  const rows = await context.deps.systemDb.select().from(r).where(and(eq(r.spaceId, s.space.id), isNull(r.botId))).orderBy(r.createdAt)
  return { canEdit: s.admin, rules: await viewRules(context, rows, { bot: false, space: s.admin }) }
}

export async function addRule(context: Ctx, input: { botId?: string; spaceId?: string; effect: 'allow' | 'block'; tool: string; pattern?: string }) {
  let spaceId: string, orgId: string, botId: string | null = null
  if (input.botId) {
    const a = await botOf(context, input.botId)
    if (!a.control) deny('Cần là chủ bot hoặc quản trị space để sửa luật của bot')
    spaceId = a.bot.spaceId; orgId = a.bot.orgId; botId = a.bot.id
  } else {
    const s = await spaceOf(context, input.spaceId!)
    if (!s.admin) deny('Chỉ owner hoặc admin space sửa được luật của space')
    spaceId = s.space.id; orgId = s.space.orgId
  }
  const [row] = await context.deps.systemDb.insert(schema.approvalRule)
    .values({ orgId, spaceId, botId, effect: input.effect, tool: input.tool, pattern: input.pattern || null, createdBy: context.user.id }).returning()
  const [v] = await viewRules(context, [row], { bot: true, space: true })
  return v
}

export async function removeRule(context: Ctx, id: string) {
  const sys = context.deps.systemDb
  const [r] = await sys.select().from(schema.approvalRule).where(eq(schema.approvalRule.id, id))
  if (!r || r.orgId !== context.orgId) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy luật' })
  if (r.botId) {
    // botOf kiểm người xem còn thấy bot; người đặt luật tự xoá được luật của mình dù không điều khiển bot.
    const a = await botOf(context, r.botId)
    if (!a.control && r.createdBy !== context.user.id) deny('Cần là chủ bot hoặc quản trị space để sửa luật của bot')
  } else if (!(await spaceOf(context, r.spaceId)).admin) deny('Chỉ owner hoặc admin space sửa được luật của space')
  await sys.delete(schema.approvalRule).where(eq(schema.approvalRule.id, id))
  return { ok: true as const }
}

export async function spaceGet(context: Ctx, spaceId: string) {
  const s = await spaceOf(context, spaceId)
  return { minMode: await minOf(context, spaceId), spaceName: s.space.name, canManage: s.admin }
}

export async function spaceSet(context: Ctx, spaceId: string, minMode: Mode) {
  const s = await spaceOf(context, spaceId)
  if (!s.admin) deny('Chỉ owner hoặc admin space đổi được')
  await context.deps.systemDb.insert(schema.spaceApprovalPolicy).values({ spaceId, orgId: s.space.orgId, minMode })
    .onConflictDoUpdate({ target: schema.spaceApprovalPolicy.spaceId, set: { minMode } })
  return { minMode }
}

const LOG_PAGE = 50
/** Giờ trong cursor: ISO UTC tới micro giây, như `cursorAt` của db. */
const CURSOR_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/

function readCursor(cursor: string): { at: string; id: string } {
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { at?: unknown; id?: unknown }
    if (typeof v.at === 'string' && CURSOR_AT.test(v.at) && !Number.isNaN(Date.parse(v.at)) && typeof v.id === 'string' && v.id) return { at: v.at, id: v.id }
  } catch {}
  throw new ORPCError('BAD_REQUEST', { message: 'Cursor không hợp lệ' })
}

const SECRET_MIN = 4
/**
 * Các dạng một giá trị bí mật có thể hiện trong chữ, như `forms()` của bộ che runtime: thường, base64 (có và không padding), base64url,
 * phần base64 ổn định của các khối 3 byte đầy đủ, URL-encoded (cả dạng `+` cho dấu cách), và dạng thoát trong chuỗi JSON.
 */
function secretForms(v: string): string[] {
  const buf = Buffer.from(v)
  const b64 = buf.toString('base64')
  // Phần base64 của các khối 3 byte đầy đủ: giống nhau dù sau giá trị còn gì (vd `echo $X | base64`).
  const stable = buf.subarray(0, buf.length - (buf.length % 3))
  const out = [v, b64, b64.replace(/=+$/, ''), buf.toString('base64url'), encodeURIComponent(v), encodeURIComponent(v).replace(/%20/g, '+'), JSON.stringify(v).slice(1, -1)]
  if (stable.length >= 6) out.push(stable.toString('base64'), stable.toString('base64url'))
  return [...new Set(out)].filter((x) => x.length >= SECRET_MIN)
}

/** Che giá trị bí mật của space trong chữ nhật ký: mỗi lần xuất hiện (mọi dạng) thành `[bí mật: tên]`, vùng chồng nhau gộp lại. */
export function secretValueRedactor(secrets: Array<{ name: string; value: string }>): (text: string) => string {
  const pats = secrets.filter((s) => s.value.length >= SECRET_MIN).flatMap((s) => secretForms(s.value).map((p) => ({ p, name: s.name })))
  if (!pats.length) return (t) => t
  return (text) => {
    if (!text) return text
    const hits: Array<{ s: number; e: number; name: string }> = []
    for (const { p, name } of pats) for (let i = text.indexOf(p); i !== -1; i = text.indexOf(p, i + 1)) hits.push({ s: i, e: i + p.length, name })
    if (!hits.length) return text
    hits.sort((a, b) => a.s - b.s || b.e - a.e)
    let out = '', at = 0
    for (let k = 0; k < hits.length;) {
      const g = hits[k]!
      let e = g.e, best = g
      for (k++; k < hits.length && hits[k]!.s < e; k++) { if (hits[k]!.e - hits[k]!.s > best.e - best.s) best = hits[k]!; e = Math.max(e, hits[k]!.e) }
      out += `${text.slice(at, g.s)}[bí mật: ${best.name}]`; at = e
    }
    return out + text.slice(at)
  }
}

/**
 * Nhật ký quyết định duyệt của space. Quản trị space (owner, admin) xem mọi bot; người khác chỉ bot mình sở hữu.
 * Truy vấn luôn lọc space_id và chạy dưới RLS, nên cursor giả hay cursor của space khác không đọc được dòng ngoài space.
 * Tóm tắt và lý do được che lần nữa trước khi trả: giá trị bí mật của space (mọi dạng) rồi tới khoá theo tiền tố
 * (bản lưu đã qua bộ che của runtime khi có).
 */
export async function listDecisionLog(context: Ctx, input: { spaceId: string; botId?: string; verdict?: DecisionVerdict; cursor?: string }) {
  const s = await spaceOf(context, input.spaceId)
  const b = schema.bot
  const bots = await context.deps.systemDb.select({ id: b.id, name: b.name, mascot: b.mascot }).from(b)
    .where(and(eq(b.spaceId, s.space.id), eq(b.orgId, context.orgId), isNull(b.deletedAt), ...(s.admin ? [] : [eq(b.ownerId, context.user.id)]))).orderBy(asc(b.name))
  if (input.botId && !bots.some((x) => x.id === input.botId)) deny('Bạn không xem được nhật ký của bot này')
  const before = input.cursor ? readCursor(input.cursor) : undefined
  if (!bots.length) return { items: [], next: null, bots: [] }
  const botIds = input.botId ? [input.botId] : bots.map((x) => x.id)
  const master = context.deps.env.masterKey
  const rows = await withTenant(context.deps.appDb, context.tenant, (tx) => listDecisions(tx, master, { spaceId: s.space.id, botIds, verdict: input.verdict, before, limit: LOG_PAGE + 1 }))
  const page = rows.slice(0, LOG_PAGE)
  const last = page.at(-1)
  const next = rows.length > LOG_PAGE && last ? Buffer.from(JSON.stringify({ at: last.cursorAt, id: last.id })).toString('base64url') : null
  // Mọi bí mật của space (không theo bot): đọc bằng systemDb vì người xem có thể không phải người quản lý bí mật; giá trị không rời hàm này.
  const values = page.length ? await context.deps.systemDb.transaction((tx) => secretValuesForBot(tx, master, { spaceId: s.space.id, botId: null })) : []
  const hide = secretValueRedactor(values)
  const clean = (t: string) => redactKeys(hide(t))
  return {
    items: page.map((r) => ({
      id: r.id, at: r.createdAt, botId: r.botId, botName: r.botName, botMascot: r.botMascot, tool: r.tool,
      summary: clean(r.summary), verdict: r.verdict, source: r.source, reason: r.reason == null ? null : clean(r.reason), decidedByName: r.decidedByName, decidedForName: r.decidedForName, hasNote: r.hasNote,
    })),
    next, bots,
  }
}
