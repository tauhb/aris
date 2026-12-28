// NC23a: link chỉ đọc chia sẻ một đoạn hội thoại riêng với bot. RPC của người tạo + dựng bản chụp cho trang công khai.
import { ORPCError } from '@orpc/server'
import { and, asc, desc, eq, gt, gte, inArray, lt, lte, sql } from 'drizzle-orm'
import { botThreadOf, buildRedactor, countActiveShares, createShare, decodeMessageRows, listShares, orgPolicyOf, recordAudit, revokeShare, schema, secretValuesForBot, withKeys, withTenant, type Db, type ThreadRow, type ThreadShareRow } from '@aris/db'
import { draftText, KEY_LIKE, SHARE_ACTIVE_MAX, SHARE_EXPIRY, type DraftsCard, type SharedChat, type ThreadShare } from '@aris/contracts'
import type { UserCtx } from './send.ts'

type Scope = 'session' | 'all'
const SHOWN = new Set(['plot', 'search', 'drafts', 'citations'])
const HIDDEN = { kind: 'hidden' as const }
const RANGE_MAX = 5000
const DAY = 86_400_000

/** Bộ che chữ cho bản chia sẻ: bộ che của bot (giá trị bí mật của space mọi dạng, rồi khoá theo tiền tố) và thêm mọi chuỗi trông như khoá (KEY_LIKE, tức base64 dài), trừ chuỗi nằm trong URL http(s) hay dấu che đã có. */
export type Redact = (t: string) => string
// Miễn che: scheme + host + path của URL (không có userinfo; query và fragment vẫn quét theo mẫu chung), và đúng dấu che do bộ che sinh ra. Path đi qua `maskPath` (từng đoạn), không miễn hẳn.
const SKIP = /https?:\/\/(?![^\s/?#]*@)[^\s/?#<>"'\])]*(?:\/[^\s?#<>"'\])]*)?|\[bí mật: ([a-z0-9][a-z0-9._/-]{1,63})\]|\[khoá bị che · \d+ ký tự\]/g
const KEYLIKE_G = KEY_LIKE.map((r) => new RegExp(r.source, 'g'))
const mark = (n: number) => `[khoá bị che · ${n} ký tự]`
// Token nằm trong path: bot Telegram, webhook Discord, webhook Slack.
const PATH_TOKENS: Array<[RegExp, (m: string, ...g: string[]) => string]> = [
  [/bot\d+:[A-Za-z0-9_-]{30,}/g, (m) => mark(m.length)],
  [/(\/api\/webhooks\/\d+\/)([A-Za-z0-9_-]{60,})/g, (_m, pre, tok) => pre + mark(tok.length)],
  [/(hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/)([A-Za-z0-9]{20,})/g, (_m, pre, tok) => pre + mark(tok.length)],
]
const mixed = (t: string) => /[A-Za-z]/.test(t) && /\d/.test(t)
/** Đoạn path trông như mã (id Google Docs, SHA commit): đoạn đơn ≥ 32 ký tự lẫn chữ-số hoặc hoa-thường; đoạn có gạch nối/gạch dưới/chấm (slug) chỉ che từng từ ≥ 8 ký tự lẫn chữ và số (id Notion cuối slug). Slug đọc được giữ nguyên. */
function maskSegment(seg: string): string {
  let out = KEYLIKE_G.slice(0, 3).reduce((o, re) => o.replace(re, (m) => mark(m.length)), seg)
  if (out !== seg || seg.length < 32) return out
  // Không có - _ . : che từng đoạn liền [A-Za-z0-9+=] dài ≥ 32 trộn chữ số hoặc hoa thường (kể cả khi dính `:` `;` `~`…).
  if (!/[-_.]/.test(seg)) return seg.replace(/[A-Za-z0-9+=]{32,}/g, (m) => (mixed(m) || (/[a-z]/.test(m) && /[A-Z]/.test(m)) ? mark(m.length) : m))
  return seg.replace(/[A-Za-z0-9+=]{8,}/g, (m) => (mixed(m) ? mark(m.length) : m))
}
function maskPath(url: string): string {
  const u = PATH_TOKENS.reduce((o, [re, f]) => o.replace(re, f as never), url)
  const i = u.indexOf('/', u.indexOf('//') + 2)
  if (i < 0) return u
  return u.slice(0, i) + u.slice(i).split('/').map((seg) => (seg.startsWith('[khoá') || seg.includes('[khoá bị che') ? seg : maskSegment(seg))).join('/')
}
export function buildRedact(secrets: Array<{ name: string; value: string }>): Redact {
  const bot = withKeys(buildRedactor(secrets))
  const names = new Set(secrets.map((s) => s.name))
  const generic = (t: string) => KEYLIKE_G.reduce((out, re) => out.replace(re, (m) => `[khoá bị che · ${m.length} ký tự]`), t)
  return (t) => {
    if (!t) return t
    const x = bot(t)
    let out = '', at = 0
    for (const m of x.matchAll(SKIP)) {
      // Dấu `[bí mật: tên]` chỉ được miễn khi tên là một bí mật có thật của space (chữ người dùng gõ không được miễn).
      if (m[1] !== undefined && !names.has(m[1])) continue
      out += generic(x.slice(at, m.index!)) + (m[1] === undefined && /^https?:/.test(m[0]) ? maskPath(m[0]) : m[0]); at = m.index! + m[0].length
    }
    return out + generic(x.slice(at))
  }
}
const MARK = /\[(?:bí mật: |khoá bị che)/g
const marks = (t: string) => (t.match(MARK) ?? []).length

async function redactOf(db: Db, master: Buffer, spaceId: string): Promise<Redact> {
  return buildRedact(await db.transaction((tx) => secretValuesForBot(tx, master, { spaceId, botId: null })))
}

const deep = (v: unknown, r: Redact): unknown =>
  typeof v === 'string' ? r(v) : Array.isArray(v) ? v.map((x) => deep(x, r)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, r)])) : v

const pick = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.flatMap((k) => (k in o && o[k] !== undefined ? [[k, o[k]]] : [])))
/** Thẻ hiện được trên link, dựng lại theo danh sách trường cho phép (trường lạ không ra): plot, search, drafts (bản cuối, không `to`), citations (chỉ tên nguồn). Còn lại, kể cả thẻ chờ hay duyệt, là `hidden`. */
export function sharedCardOf(card: Record<string, unknown>): Record<string, unknown> | { kind: 'hidden' } {
  const kind = card.kind
  if (typeof kind !== 'string' || !SHOWN.has(kind)) return HIDDEN
  if (kind === 'citations') return { kind, items: (Array.isArray(card.items) ? card.items : []).flatMap((i) => (i && typeof (i as { title?: unknown }).title === 'string' ? [{ title: (i as { title: string }).title }] : [])) }
  if (kind === 'plot') return { kind, ...pick(card, ['id', 'title', 'plotKind', 'x', 'y', 'group', 'unit', 'note', 'rows', 'rowCount']) }
  if (kind === 'search') {
    const results = (Array.isArray(card.results) ? card.results : []).flatMap((r) => (r && typeof (r as { url?: unknown }).url === 'string' ? [{ title: String((r as { title?: unknown }).title ?? ''), url: (r as { url: string }).url }] : []))
    return { kind, ...pick(card, ['id', 'queries', 'source', 'resultCount']), results }
  }
  const d = card as unknown as DraftsCard
  if (!Array.isArray(d.variants)) return HIDDEN
  const variants = d.variants.map((v, i) => { const t = draftText({ ...d, edited: d.edited ?? {} }, i); return { label: v.label, ...(t.subject !== undefined ? { subject: t.subject } : {}), body: t.body } })
  return { kind, type: d.type, ...pick(card, ['title', 'platform']), chosen: d.chosen ?? null, edited: {}, variants }
}

type Row = { id: string; seq: number; role: 'user' | 'bot'; at: Date; text: string; files: string[]; cards: Array<Record<string, unknown> | { kind: 'hidden' }> }

/** Tin user/bot trong [from, to] của thread, chữ đã che; đếm chỗ bí mật mới bị che và thẻ không hiện. Đọc bằng systemDb sau khi đã kiểm quyền. */
async function rangeOf(db: Db, master: Buffer, th: { id: string; spaceId: string }, from: number, to: number, redact: Redact): Promise<{ rows: Row[]; secrets: number; hidden: number }> {
  const raw = await db.select().from(schema.message)
    .where(and(eq(schema.message.threadId, th.id), inArray(schema.message.role, ['user', 'bot']), gte(schema.message.seq, from), lte(schema.message.seq, to)))
    .orderBy(asc(schema.message.seq)).limit(RANGE_MAX)
  const msgs = await db.transaction((tx) => decodeMessageRows(tx, master, th.spaceId, raw))
  let secrets = 0, hidden = 0
  const red = (t: string) => { const o = redact(t); secrets += Math.max(0, marks(o) - marks(t)); return o }
  const rows = msgs.map((m): Row => {
    const text = m.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n\n')
    const cards = m.blocks.flatMap((b) => {
      if (b.type !== 'card') return []
      const c = sharedCardOf(b.card)
      if (c.kind === 'hidden') { hidden++; return [c] }
      return [deep(c, red) as Record<string, unknown>]
    })
    return { id: m.id, seq: m.seq, role: m.role as 'user' | 'bot', at: m.createdAt, text: red(text), files: m.blocks.flatMap((b) => (b.type === 'file' ? [red(b.name)] : [])), cards }
  })
  return { rows, secrets, hidden }
}

export async function renderShared(db: Db, master: Buffer, share: Pick<ThreadShareRow, 'fromSeq' | 'toSeq' | 'createdAt'>, th: { id: string; spaceId: string; botId: string | null }): Promise<SharedChat> {
  const [b] = th.botId ? await db.select({ name: schema.bot.name, mascot: schema.bot.mascot }).from(schema.bot).where(eq(schema.bot.id, th.botId)) : []
  const redact = await redactOf(db, master, th.spaceId)
  const { rows } = await rangeOf(db, master, th, share.fromSeq, share.toSeq, redact)
  return {
    botName: redact(b?.name ?? 'Bot'), mascot: b?.mascot ?? 'aris', takenAt: share.createdAt.toISOString(),
    messages: rows.map((r) => ({ id: r.id, role: r.role, at: r.at.toISOString(), text: r.text, cards: r.cards, files: r.files })),
  }
}

/** Chỉ đọc thread riêng đã có của người gọi (không tạo). th null khi chưa có thread. */
async function botOf(context: UserCtx, botId: string, forWrite: boolean): Promise<{ b: { id: string }; th: ThreadRow | null }> {
  return withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const [b] = await tx.select({ id: schema.bot.id, archivedAt: schema.bot.archivedAt }).from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) throw new ORPCError('NOT_FOUND')
    if (forWrite && b.archivedAt) throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot đang lưu trữ, khôi phục trong Cài đặt → Đã lưu trữ.' })
    return { b, th: await botThreadOf(tx, { botId: b.id, userId: context.user.id }) }
  })
}

/** Khoảng seq theo phạm vi tại lúc gọi. Phiên hiện tại: từ tin đầu của segment đang mở. null khi không có tin nào. */
export async function rangeFor(db: Db, th: { id: string; nextSeq: number }, scope: Scope, cap = RANGE_MAX): Promise<{ from: number; to: number } | null> {
  const to = Number(th.nextSeq) - 1
  let from = 1
  if (scope === 'session') {
    const [s] = await db.select({ at: schema.chatSession.startedAt, segment: schema.chatSession.segment, reason: schema.chatSession.reason }).from(schema.chatSession).where(eq(schema.chatSession.threadId, th.id)).orderBy(desc(schema.chatSession.segment)).limit(1)
    // Phiên đầu (segment 1) tạo dòng chậm, sau tin đầu tiên của người; các tin trước dòng đó vẫn thuộc phiên đầu nên từ tin đầu thread.
    if (s && s.segment > 1) {
      // Mốc theo vạch chia (tin system đầu tiên từ lúc mở phiên), không theo thời gian của tin người: phiên idle/full mở sau khi tin người kích đổi đã được ghi.
      const [div] = await db.select({ seq: schema.message.seq }).from(schema.message)
        .where(and(eq(schema.message.threadId, th.id), eq(schema.message.role, 'system'), gte(schema.message.createdAt, s.at))).orderBy(asc(schema.message.seq)).limit(1)
      const [m] = await db.select({ seq: schema.message.seq }).from(schema.message)
        .where(and(eq(schema.message.threadId, th.id), inArray(schema.message.role, ['user', 'bot']), div ? gt(schema.message.seq, div.seq) : gte(schema.message.createdAt, s.at))).orderBy(asc(schema.message.seq)).limit(1)
      // Phiên tự đổi (idle, full): tin cuối trước vạch là tin người kích đổi, thuộc phiên mới.
      let trigger: number | null = null
      if (div && (s.reason === 'idle' || s.reason === 'full')) {
        const [prev] = await db.select({ seq: schema.message.seq, role: schema.message.role }).from(schema.message)
          .where(and(eq(schema.message.threadId, th.id), inArray(schema.message.role, ['user', 'bot']), lt(schema.message.seq, div.seq))).orderBy(desc(schema.message.seq)).limit(1)
        if (prev?.role === 'user') trigger = prev.seq
      }
      if (!m && trigger === null) return null
      from = Math.min(trigger ?? Infinity, m?.seq ?? Infinity)
    }
  }
  if (to < from) return null
  // Quá trần thì giữ phần MỚI nhất (đoạn người hay muốn chia sẻ); from/to lưu khớp đúng những gì hiện.
  const newest = await db.select({ seq: schema.message.seq }).from(schema.message)
    .where(and(eq(schema.message.threadId, th.id), inArray(schema.message.role, ['user', 'bot']), gte(schema.message.seq, from), lte(schema.message.seq, to))).orderBy(desc(schema.message.seq)).limit(cap)
  if (newest.length === cap) from = Math.max(from, newest[cap - 1]!.seq)
  return { from, to }
}

const urlOf = (context: UserCtx, key: string) => `${new URL(context.deps.env.baseUrl).origin}/share/${key}`
const viewOf = (context: UserCtx, s: ThreadShareRow): ThreadShare => ({ id: s.id, scope: s.scope, createdAt: s.createdAt.toISOString(), expiresAt: s.expiresAt?.toISOString() ?? null, viewCount: s.viewCount, url: urlOf(context, s.key) })

export async function listChatShares(context: UserCtx, botId: string): Promise<ThreadShare[]> {
  const { th } = await botOf(context, botId, false)
  if (!th) return []
  const rows = await withTenant(context.deps.appDb, context.tenant, (tx) => listShares(tx, { threadId: th.id, userId: context.user.id, now: new Date() }))
  return rows.map((s) => viewOf(context, s))
}

export async function previewChatShare(context: UserCtx, input: { botId: string; scope: Scope }): Promise<{ messages: number; hiddenCards: number; secrets: number; from: string }> {
  if (!(await orgPolicyOf(context.deps.systemDb, context.tenant.orgId)).chatShare) throw new ORPCError('FORBIDDEN', { message: 'Tổ chức đã tắt chia sẻ hội thoại bằng link.' })
  const { th } = await botOf(context, input.botId, false)
  const db = context.deps.systemDb
  const r = th ? await rangeFor(db, th, input.scope) : null
  if (!th || !r) return { messages: 0, hiddenCards: 0, secrets: 0, from: new Date().toISOString() }
  const { rows, secrets, hidden } = await rangeOf(db, context.deps.env.masterKey, th, r.from, r.to, await redactOf(db, context.deps.env.masterKey, th.spaceId))
  return { messages: rows.length, hiddenCards: hidden, secrets, from: (rows[0]?.at ?? new Date()).toISOString() }
}

export async function createChatShare(context: UserCtx, input: { botId: string; scope: Scope; expiry: (typeof SHARE_EXPIRY)[number] }): Promise<ThreadShare & { secrets: number }> {
  const db = context.deps.systemDb
  if (!(await orgPolicyOf(db, context.tenant.orgId)).chatShare) throw new ORPCError('FORBIDDEN', { message: 'Tổ chức đã tắt chia sẻ hội thoại bằng link.' })
  const { b, th } = await botOf(context, input.botId, true)
  const r = th ? await rangeFor(db, th, input.scope) : null
  if (!th || !r) throw new ORPCError('BAD_REQUEST', { message: 'Chưa có tin nào để chia sẻ.' })
  const now = new Date()
  const expiresAt = input.expiry === 'never' ? null : new Date(now.getTime() + (input.expiry === '7d' ? 7 : 30) * DAY)
  const { rows: shown, secrets } = await rangeOf(db, context.deps.env.masterKey, th, r.from, r.to, await redactOf(db, context.deps.env.masterKey, th.spaceId))
  const row = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
    // Khoá theo thread để hai lần tạo cùng lúc không vượt hạn mức.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'share:' + th.id}))`)
    if ((await countActiveShares(tx, th.id, now)) >= SHARE_ACTIVE_MAX) throw new ORPCError('BAD_REQUEST', { message: `Đã có ${SHARE_ACTIVE_MAX} link còn hiệu lực. Thu hồi bớt rồi tạo lại.` })
    const made = await createShare(tx, { orgId: th.orgId, spaceId: th.spaceId, threadId: th.id, userId: context.user.id, scope: input.scope, fromSeq: r.from, toSeq: r.to, expiresAt })
    const [s] = await tx.select().from(schema.threadShare).where(eq(schema.threadShare.id, made.id))
    return s!
  })
  // Vai thành viên thường không ghi được audit_event qua RLS (như api-keys): ghi bằng systemDb ngay sau khi link đã tạo.
  await db.transaction((tx) => recordAudit(tx, { orgId: context.tenant.orgId, actorUserId: context.user.id, action: 'chat_share.create', targetKind: 'thread_share', targetId: row.id, detail: { botId: b.id, scope: input.scope, expiry: input.expiry, messages: shown.length } }))
  return { ...viewOf(context, row), secrets }
}

export async function revokeChatShare(context: UserCtx, id: string): Promise<{ ok: true }> {
  await withTenant(context.deps.appDb, context.tenant, async (tx) => {
    if (!(await revokeShare(tx, { id, userId: context.user.id, now: new Date() }))) throw new ORPCError('NOT_FOUND')
  })
  await context.deps.systemDb.transaction((tx) => recordAudit(tx, { orgId: context.tenant.orgId, actorUserId: context.user.id, action: 'chat_share.revoke', targetKind: 'thread_share', targetId: id }))
  return { ok: true }
}
