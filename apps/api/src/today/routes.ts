// NC21a "Hôm nay": tổng quan của người đang đăng nhập, nhận/bỏ đề xuất, trả lời câu hỏi đã thôi chờ, công tắc cá nhân.
import { ORPCError } from '@orpc/server'
import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm'
import { redactKeys, ReportBody, type Evidence, type EvidenceKind } from '@aris/contracts'
import { DEFAULT_TIMEZONE, isAdminRole, markLateAnswered, openApprovalsFor, openWatchCount, openWatchItems, openWorkTitles, readMemory, readMessage, schema, STALE_WORK_DAYS, todayCards, unmarkLateAnswered, validTimezone, withTenant, type Tenant, type Tx } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { sendMessage } from '../send.ts'
import { watchRowsOf } from './watches.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string; role: 'owner' | 'admin' | 'member' }
type Suggestion = typeof schema.assistantSuggestion.$inferSelect

const NOT_FOUND = 'Đề xuất không còn.'
const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()

/** Nhãn và đường dẫn hiện cho một dẫn chứng. */
export function labelOf(e: Evidence, botId: string): { label: string; link: string | null } {
  switch (e.kind) {
    case 'message': return { label: 'Tin nhắn', link: `/app/${botId}` }
    case 'memory': return { label: 'Trí nhớ', link: '/app/memory' }
    case 'open_work': return { label: 'Việc dở', link: `/app/${botId}` }
    default: return { label: 'Routine', link: `/app/routines/${e.sourceId}` }
  }
}

/** Nguồn của một dẫn chứng còn đó không (người đọc bằng RLS của chính mình). */
async function sourceAlive(tx: Tx, master: Buffer, s: Suggestion, e: Evidence): Promise<boolean> {
  const kind: EvidenceKind = e.kind
  if (kind === 'message') return !!(await readMessage(tx, master, e.sourceId))
  if (kind === 'open_work') {
    const [w] = await tx.select({ state: schema.openWork.state }).from(schema.openWork).where(eq(schema.openWork.id, e.sourceId))
    return w?.state === 'open'
  }
  if (kind === 'routine') {
    const [r] = await tx.select({ archivedAt: schema.routine.archivedAt }).from(schema.routine).where(eq(schema.routine.id, e.sourceId))
    return !!r && r.archivedAt === null
  }
  // memory: sourceId dạng <docId>:<itemId>
  const cut = e.sourceId.indexOf(':')
  if (cut < 0) return false
  const docId = e.sourceId.slice(0, cut), itemId = e.sourceId.slice(cut + 1)
  const [d] = await tx.select({ id: schema.memoryDocument.id, spaceId: schema.memoryDocument.spaceId, scope: schema.memoryDocument.scope, botId: schema.memoryDocument.botId, userId: schema.memoryDocument.userId })
    .from(schema.memoryDocument).where(eq(schema.memoryDocument.id, docId))
  if (!d || (d.scope === 'bot' && d.userId !== s.userId)) return false
  const state = await readMemory(tx, master, d.scope === 'bot'
    ? { spaceId: d.spaceId, scope: 'bot', botId: d.botId!, userId: d.userId! } : { spaceId: d.spaceId, scope: 'shared' })
  const item = state.items.find((i) => i.id === itemId)
  // Nguồn lúc viết đề xuất đã che khoá bí mật: so cả chữ gốc lẫn chữ đã che.
  return !!item && [item.text, redactKeys(item.text)].some((t) => norm(t).includes(norm(e.quote)))
}

/** Spec mục 6: đề xuất mở mà mất nguồn thì hết hạn (UPDATE state) và bỏ khỏi danh sách. */
async function stillSourced(tx: Tx, master: Buffer, sugg: Suggestion[]): Promise<Suggestion[]> {
  const live: Suggestion[] = []
  for (const s of sugg) {
    let ok = true
    for (const e of s.evidence) if (!(await sourceAlive(tx, master, s, e))) { ok = false; break }
    if (ok) live.push(s)
    else await tx.update(schema.assistantSuggestion).set({ state: 'expired', decidedAt: new Date() }).where(and(eq(schema.assistantSuggestion.id, s.id), eq(schema.assistantSuggestion.state, 'open')))
  }
  return live
}

async function timezoneOf(c: Ctx): Promise<string> {
  const [p] = await c.deps.systemDb.select({ tz: schema.userProfile.timezone }).from(schema.userProfile).where(eq(schema.userProfile.userId, c.user.id))
  return p?.tz && validTimezone(p.tz) ? p.tz : DEFAULT_TIMEZONE
}

/** Báo cáo ngày lưu ở DB có thể lệch dạng (đổi phiên bản): hỏng thì không hiện, không làm sập cả trang. */
function reportOf(r: typeof schema.dailyReport.$inferSelect | undefined): { day: string; body: ReportBody } | null {
  if (!r) return null
  const body = ReportBody.safeParse(r.body)
  return body.success ? { day: String(r.day), body: body.data } : null
}

function liveBots(tx: Tx, orgId: string) {
  const b = schema.bot
  return tx.select({ id: b.id, name: b.name, spaceId: b.spaceId }).from(b).where(and(eq(b.orgId, orgId), isNull(b.archivedAt), isNull(b.deletedAt)))
}

/**
 * Số cho huy hiệu "Hôm nay" ở thanh bên: nhẹ, không ghi DB, không kiểm nguồn từng đề xuất.
 * = đề xuất mở của bot còn sống + theo dõi. Thẻ và workflow đang chờ chỉ đếm ở "Chờ bạn" (`waitingCount`), để một việc không lên hai huy hiệu.
 * Số này có thể lớn hơn `overview.badge` (đề xuất mất nguồn chỉ bị loại ở overview); trang Hôm nay ghi đè bằng số overview.
 */
export async function todayBadge(c: Ctx) {
  return withTenant(c.deps.appDb, c.tenant, async (tx) => {
    const bots = await liveBots(tx, c.orgId)
    if (!bots.length) return { count: 0 }
    const a = schema.assistantSuggestion
    const [open] = await tx.select({ n: count() }).from(a).where(and(eq(a.state, 'open'), inArray(a.botId, bots.map((b) => b.id))))
    return { count: (open?.n ?? 0) + (await openWatchCount(c.deps.systemDb, c.user.id)) }
  })
}

export async function todayOverview(c: Ctx) {
  const master = c.deps.env.masterKey
  const now = new Date()
  const [pol] = await c.deps.systemDb.select({ on: schema.orgPolicy.proactiveEnabled }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, c.orgId))
  return withTenant(c.deps.appDb, c.tenant, async (tx) => {
    const [pref] = await tx.select().from(schema.proactivePref)
    // Chỉ bot còn sống: bot đã lưu trữ hay xoá thì đề xuất, việc dở, thẻ của nó không hiện.
    const bots = await liveBots(tx, c.orgId)
    const name = new Map(bots.map((b) => [b.id, b.name]))
    const [report] = await tx.select().from(schema.dailyReport).orderBy(desc(schema.dailyReport.day)).limit(1)
    const [night] = await tx.select().from(schema.proactiveNight).orderBy(desc(schema.proactiveNight.night)).limit(1)
    const sugg = await tx.select().from(schema.assistantSuggestion).where(eq(schema.assistantSuggestion.state, 'open')).orderBy(desc(schema.assistantSuggestion.createdAt))
    // Đề xuất mở của bot không còn sống hết hạn ngay (như mất nguồn), phần còn lại mới kiểm nguồn.
    const gone = sugg.filter((s) => !name.has(s.botId))
    if (gone.length) await tx.update(schema.assistantSuggestion).set({ state: 'expired', decidedAt: now }).where(and(inArray(schema.assistantSuggestion.id, gone.map((s) => s.id)), eq(schema.assistantSuggestion.state, 'open')))
    const live = await stillSourced(tx, master, sugg.filter((s) => name.has(s.botId)))
    const cards = (await todayCards(tx, master, { userId: c.user.id, now })).filter((x) => name.has(x.botId))
    const staleBefore = now.getTime() - STALE_WORK_DAYS * 86_400_000
    const work = (await openWorkTitles(tx, master, { userId: c.user.id, state: 'open' }))
      .filter((w) => name.has(w.botId))
      .map((w) => ({ id: w.id, botId: w.botId, title: w.title, updatedAt: w.updatedAt.toISOString(), stale: w.updatedAt.getTime() < staleBefore, dueAt: w.dueAt?.toISOString() ?? null, owed: w.notifiedAt !== null }))
    const watches = await watchRowsOf(tx, master, c.user.id)
    const watchItems = (await openWatchItems(tx, c.user.id)).filter((w) => name.has(w.botId))
    // NC19: thẻ duyệt workflow; RLS giữ trong space của người gọi, thẻ mở quá hạn chưa được bộ quét đóng thì ẩn.
    const workflowApprovals = (await openApprovalsFor(tx, master, { orgId: c.orgId, userId: c.user.id })).filter((a) => a.decision !== null || new Date(a.expiresAt) > now)
    return {
      enabled: pol?.on ?? false, mine: pref?.enabled ?? true, isAdmin: isAdminRole(c.role),
      report: reportOf(report),
      night: night ? { night: String(night.night), state: night.state as 'running' | 'done' | 'skipped_budget' | 'failed' } : null,
      cards: cards.map((x) => ({ botId: x.botId, botName: name.get(x.botId) ?? '', threadId: x.threadId, messageId: x.messageId, runId: x.runId, kind: x.kind, late: x.late, card: x.card, since: x.since, place: x.place })),
      suggestions: live.map((s) => ({
        id: s.id, botId: s.botId, botName: name.get(s.botId) ?? '', title: s.title, draft: s.draft, night: String(s.night), createdAt: s.createdAt.toISOString(),
        evidence: s.evidence.map((e) => ({ ...e, ...labelOf(e, s.botId) })),
      })),
      openWork: work.map((w) => ({ ...w, botName: name.get(w.botId) ?? '' })),
      badge: live.length + watchItems.length,
      watches,
      workflowApprovals,
      watchItems: watchItems.map((w) => ({ id: w.id, routineId: w.routineId, botId: w.botId, botName: name.get(w.botId) ?? '', title: w.title, summary: w.summary, urgent: w.urgent, createdAt: w.createdAt.toISOString() })),
    }
  })
}

/** Nhận đề xuất: lần đầu chuyển open thành accepted; gọi lại vẫn trả bản nháp. Đề xuất người khác không thấy (RLS) nên NOT_FOUND. */
export async function todayAccept(c: Ctx, i: { id: string }) {
  return withTenant(c.deps.appDb, c.tenant, async (tx) => {
    const [s] = await tx.select().from(schema.assistantSuggestion).where(eq(schema.assistantSuggestion.id, i.id))
    if (!s || s.state === 'dismissed' || s.state === 'expired') throw new ORPCError('NOT_FOUND', { message: NOT_FOUND })
    if (s.state === 'open') await tx.update(schema.assistantSuggestion).set({ state: 'accepted', decidedAt: new Date() }).where(eq(schema.assistantSuggestion.id, i.id))
    return { botId: s.botId, draft: s.draft }
  })
}

export async function todayDismiss(c: Ctx, i: { id: string; reason: string }) {
  const n = await withTenant(c.deps.appDb, c.tenant, (tx) => tx.update(schema.assistantSuggestion).set({ state: 'dismissed', dismissReason: i.reason, decidedAt: new Date() })
    .where(and(eq(schema.assistantSuggestion.id, i.id), eq(schema.assistantSuggestion.state, 'open'))).returning({ id: schema.assistantSuggestion.id }))
  if (!n.length) throw new ORPCError('NOT_FOUND', { message: NOT_FOUND })
  return { ok: true as const }
}

/** "HH:MM DD/MM" theo múi giờ của người gọi. */
function hhmm(iso: string | null, tz: string): string {
  if (!iso) return ''
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', hourCycle: 'h23', timeZone: tz }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
  return `${p.hour}:${p.minute} ${p.day}/${p.month}`
}

/**
 * Trả lời muộn một câu hỏi bot đã thôi chờ: đánh dấu thẻ trước (chỉ một lần), rồi gửi tin thành lượt mới.
 * Gọi lần hai không còn thẻ để đánh dấu nên NOT_FOUND; clientNonce theo thẻ là lớp chặn thứ hai.
 */
export async function todayAnswerExpired(c: Ctx, i: { messageId: string; cardId: string; answer: string }) {
  const tz = await timezoneOf(c)
  const hit = await withTenant(c.deps.appDb, c.tenant, async (tx) => {
    const q = await markLateAnswered(tx, c.deps.env.masterKey, { userId: c.user.id, messageId: i.messageId, cardId: i.cardId, at: new Date(), sealed: true })
    if (!q) return null
    // Câu hỏi của cuộc mật phải trả lời vào đúng cuộc đó. Không tra được loại thread thì ném lỗi (dấu vừa ghi huỷ theo giao dịch), không đoán là chat thường.
    const [th] = await tx.select({ kind: schema.thread.kind }).from(schema.thread).where(eq(schema.thread.id, q.threadId))
    if (th?.kind !== 'bot' && th?.kind !== 'sealed') throw new ORPCError('NOT_FOUND')
    return { ...q, sealedThreadId: th.kind === 'sealed' ? q.threadId : undefined }
  })
  if (!hit) throw new ORPCError('NOT_FOUND', { message: 'Câu hỏi không còn để trả lời muộn.' })
  try {
    await sendMessage(c, { botId: hit.botId, text: `Trả lời câu hỏi lúc ${hhmm(hit.since, tz)}: «${hit.question}» → ${i.answer}`, clientNonce: `late:${i.cardId}`, sealedThreadId: hit.sealedThreadId })
  } catch (e) {
    // Gửi không được (hết ngân sách, bot chưa có model, runtime lỗi): trả thẻ về để người dùng không mất câu hỏi.
    await withTenant(c.deps.appDb, c.tenant, (tx) => unmarkLateAnswered(tx, c.deps.env.masterKey, { userId: c.user.id, messageId: i.messageId, cardId: i.cardId, sealed: true }))
      .catch((u) => console.error(`[api] gỡ dấu trả lời muộn: ${(u as Error).name}`))
    throw e
  }
  return { ok: true as const }
}

export const todayPrefsGet = (c: Ctx) => withTenant(c.deps.appDb, c.tenant, async (tx) => {
  const [p] = await tx.select().from(schema.proactivePref)
  return { enabled: p?.enabled ?? true }
})

export async function todayPrefsSet(c: Ctx, i: { enabled: boolean }) {
  await withTenant(c.deps.appDb, c.tenant, (tx) => tx.insert(schema.proactivePref).values({ userId: c.user.id, orgId: c.orgId, enabled: i.enabled })
    .onConflictDoUpdate({ target: schema.proactivePref.userId, set: { enabled: i.enabled } }))
  return { ok: true as const }
}
