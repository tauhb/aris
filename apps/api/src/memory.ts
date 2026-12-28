import { ORPCError } from '@orpc/server'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import {
  appendEvent, bookTimezone, botThreadOf, checkExp, deleteOpenWork, listOpenWork, listRevisions, localDay, matchesForgotten, memoryCounts, MemoryError, newItemId, readMemory, resolveNotificationExact, restoreRevision, schema, setOpenWorkState, upsertOpenWork, withTenant, writeMemory,
  type MemoryItem, type MemoryScope, type MemoryState, type Tenant,
} from '@aris/db'
import type { AppDeps } from './app.ts'

export type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string } }
/**
 * Tài liệu đã kiểm quyền. Ghi chú riêng (scope bot): của người đang xem, canEdit luôn true.
 * Việc đang làm (scope bot, không userId): canEdit là quyền control. Memory chung: canEdit là owner/admin space.
 */
export interface MemTarget {
  spaceId: string; spaceName: string; scope: MemoryScope; botId?: string
  /** Người của ghi chú riêng (scope bot): người đang xem. */
  userId?: string
  canEdit: boolean
}
type Who = { kind: 'bot' | 'user' | 'review'; id: string; name: string; mascot: string | null; me: boolean }

/** Người của ghi chú riêng. Thiếu là lỗi lập trình (vd. đưa đích việc đang làm vào hàm ghi chú): không đoán người. */
function personOf(t: MemTarget): string {
  if (!t.userId) throw new Error('ghi chú riêng của bot cần userId')
  return t.userId
}

export const where = (t: MemTarget) => ({ spaceId: t.spaceId, scope: t.scope, ...(t.botId ? { botId: t.botId, userId: personOf(t) } : {}) })

/** Đổi lỗi memory thành lỗi RPC; CONFLICT kèm revision mới nhất. */
function rpcMemoryError(e: unknown): never {
  if (e instanceof MemoryError) {
    if (e.code === 'CONFLICT') throw new ORPCError('CONFLICT', { message: 'Ghi chú vừa đổi ở nơi khác.', data: { revision: e.latest?.revision ?? 0 } })
    throw new ORPCError(e.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'BAD_REQUEST', { message: e.message })
  }
  throw e
}

/** Tên người hoặc bot đã ghi; bot kèm linh vật và chủ bot (để xét quyền sửa mục bot đó ghi). */
export async function whoMap(ctx: Ctx, bys: Array<string | undefined>) {
  const ids = (k: string) => [...new Set(bys.filter((b): b is string => !!b?.startsWith(`${k}:`)).map((b) => b.slice(k.length + 1)))]
  const sys = ctx.deps.systemDb
  const users = ids('user').length ? await sys.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, ids('user'))) : []
  const bots = ids('bot').length ? await sys.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot, ownerId: schema.bot.ownerId, orgId: schema.bot.orgId }).from(schema.bot).where(inArray(schema.bot.id, ids('bot'))) : []
  return (by: string | undefined): (Who & { ownerId?: string }) | null => {
    if (!by) return null
    const [kind, id] = [by.slice(0, by.indexOf(':')), by.slice(by.indexOf(':') + 1)]
    if (kind === 'user') return { kind, id, name: users.find((u) => u.id === id)?.name ?? 'Người đã rời', mascot: null, me: id === ctx.user.id }
    // Lượt rà tự nhớ (GĐ 5F) ghi `review:<botId>`: hiện tên "Tự nhớ", không phải bot hay người.
    if (kind === 'review') return { kind, id, name: 'Tự nhớ', mascot: null, me: false }
    const b = bots.find((x) => x.id === id && x.orgId === ctx.tenant.orgId)
    return kind === 'bot' ? { kind, id, name: b?.name ?? 'Bot đã xoá', mascot: b?.mascot ?? null, me: false, ownerId: b?.ownerId } : null
  }
}

export const plain = (w: (Who & { ownerId?: string }) | null): Who | null => (w ? { kind: w.kind, id: w.id, name: w.name, mascot: w.mascot, me: w.me } : null)

/** Sửa hoặc xoá một mục: ghi chú riêng thì người của ghi chú (t.canEdit); memory chung thì owner/admin, người đã ghi, hoặc chủ bot đã ghi. */
export function canEditItem(ctx: Ctx, t: MemTarget, w: (Who & { ownerId?: string }) | null): boolean {
  if (t.scope === 'bot') return t.canEdit
  if (t.canEdit) return true
  if (!w) return false
  return w.kind === 'user' ? w.me : w.ownerId === ctx.user.id
}

export async function view(ctx: Ctx, t: MemTarget, s: MemoryState) {
  const [doc] = await ctx.deps.systemDb.select({ updatedAt: schema.memoryDocument.updatedAt, updatedBy: schema.memoryDocument.updatedBy }).from(schema.memoryDocument)
    .where(and(eq(schema.memoryDocument.spaceId, t.spaceId), eq(schema.memoryDocument.scope, t.scope),
      ...(t.scope === 'bot' ? [eq(schema.memoryDocument.botId, t.botId!), eq(schema.memoryDocument.userId, personOf(t))] : [])))
  const who = await whoMap(ctx, [...s.items.map((i) => i.by), ...s.forgotten.map((f) => f.by), doc?.updatedBy])
  return {
    revision: s.revision, spaceId: t.spaceId, spaceName: t.spaceName, canEdit: t.canEdit, canAdd: t.scope === 'shared' || t.canEdit,
    items: s.items.map((i) => ({ id: i.id, text: i.text, by: plain(who(i.by)), at: i.at ? new Date(i.at) : null, canEdit: canEditItem(ctx, t, who(i.by)), ...(i.exp ? { exp: i.exp } : {}) })),
    last: doc && s.revision ? { by: plain(who(doc.updatedBy)), at: doc.updatedAt } : null,
    forgotten: s.forgotten.map((f) => ({ id: f.id, topic: f.topic, by: plain(who(f.by)), at: f.at ? new Date(f.at) : null, canEdit: canEditItem(ctx, t, who(f.by)) })),
  }
}

/** Sau mỗi lần ghi: báo web (event memory.revised) và runtime (bỏ cache memory của runner). Không ghi nội dung vào log. */
async function changed(ctx: Ctx, t: MemTarget, revision: number | null) {
  if (revision !== null) {
    const event = { type: 'memory.revised' as const, spaceId: t.spaceId, scope: t.scope, ...(t.scope === 'bot' ? { botId: t.botId } : {}), revision }
    await ctx.deps.systemDb.transaction(async (tx) => {
      // Ghi chú riêng chỉ người đó thấy: báo thread riêng của người đó với bot (chưa có thread thì thôi). Memory chung: mọi thread của space.
      const threads = t.scope === 'bot'
        ? [await botThreadOf(tx, { botId: t.botId!, userId: personOf(t) })].filter((th) => th !== null)
        : await tx.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.spaceId, t.spaceId))
      for (const th of threads) await appendEvent(tx, ctx.deps.env.masterKey, { threadId: th.id, event })
    })
  }
  try { await ctx.deps.runtime.memoryChanged(t.spaceId, t.scope === 'bot' ? t.botId : undefined) } catch (e) { console.error('memory-changed:', (e as Error).message) }
}

export async function getMemory(ctx: Ctx, t: MemTarget) {
  const s = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => readMemory(tx, ctx.deps.env.masterKey, where(t)))
  return view(ctx, t, s)
}

/**
 * Cột trang Memory (GĐ 7 P1): mỗi sổ chỉ tên và số mục. Cùng phạm vi với memory.get — space phải là thành viên (như memTarget),
 * bot qua RLS (như botAccess) và chưa lưu trữ, ghi chú riêng chỉ của người xem. Đọc bằng appDb trong withTenant (RLS); không log nội dung.
 */
export async function memoryOverview(ctx: Ctx) {
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const spaces = await tx.select({ id: schema.space.id, name: schema.space.name }).from(schema.space)
      .innerJoin(schema.spaceMember, and(eq(schema.spaceMember.spaceId, schema.space.id), eq(schema.spaceMember.userId, ctx.user.id)))
      .orderBy(schema.space.createdAt)
    const bots = await tx.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot }).from(schema.bot)
      .where(isNull(schema.bot.archivedAt)).orderBy(schema.bot.createdAt)
    const n = await memoryCounts(tx, ctx.deps.env.masterKey, ctx.user.id)
    return [
      ...spaces.map((s) => ({ scope: 'shared' as const, id: s.id, name: s.name, count: n.shared.get(s.id) ?? 0, pending: n.pendingShared.get(s.id) ?? 0 })),
      ...bots.map((b) => ({ scope: 'bot' as const, id: b.id, name: b.name, mascot: b.mascot, count: n.perBot.get(b.id) ?? 0, pending: n.pendingPerBot.get(b.id) ?? 0 })),
    ]
  })
}

export async function updateMemory(ctx: Ctx, t: MemTarget, baseRevision: number, next: Array<{ id?: string; text: string; exp?: string | null }>) {
  const today = localDay(new Date(), await bookTimezone(ctx.deps.systemDb, { spaceId: t.spaceId, scope: t.scope, userId: t.userId }))
  const s = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const cur = await readMemory(tx, ctx.deps.env.masterKey, where(t))
    const who = await whoMap(ctx, cur.items.map((i) => i.by))
    return writeMemory(tx, ctx.deps.env.masterKey, {
      ...where(t), baseRevision, by: `user:${ctx.user.id}`,
      change: (items: MemoryItem[], forgotten) => {
        const byId = new Map(items.map((i) => [i.id, i]))
        const keep = new Set(next.flatMap((n) => (n.id ? [n.id] : [])))
        for (const n of next) if (n.id && !byId.has(n.id)) throw new ORPCError('BAD_REQUEST', { message: 'Không có mục này trong ghi chú' })
        for (const i of items) {
          const n = next.find((x) => x.id === i.id)
          const expChanged = !!n && n.exp !== undefined && (n.exp ?? undefined) !== i.exp
          if ((!keep.has(i.id) || n?.text !== i.text || expChanged) && !canEditItem(ctx, t, who(i.by))) throw new ORPCError('FORBIDDEN', { message: 'Chỉ owner/admin space sửa hoặc xoá được mục của người khác' })
        }
        const taken = new Set([...items.map((i) => i.id), ...forgotten.map((f) => f.id)])
        const out = next.map((n) => {
          const prev = n.id ? byId.get(n.id) : undefined
          const exp = n.exp === undefined ? prev?.exp : n.exp ?? undefined
          if (n.exp && n.exp !== prev?.exp) { const why = checkExp(n.exp, today); if (why) throw new ORPCError('BAD_REQUEST', { message: why }) }
          if (n.id) return { id: n.id, text: n.text, ...(exp ? { exp } : {}) }
          const id = newItemId(taken); taken.add(id)
          return { id, text: n.text, ...(exp ? { exp } : {}) }
        })
        // Người tự viết lại chủ đề đã quên: dòng "Đã quên" khớp tự gỡ (spec 6.3).
        const touched = out.filter((o) => byId.get(o.id)?.text !== o.text).map((o) => o.text)
        return { items: out, forgotten: forgotten.filter((f) => !touched.some((txt) => matchesForgotten(txt, [f.topic]))) }
      },
    })
  }).catch(rpcMemoryError)
  await changed(ctx, t, s.revision)
  return view(ctx, t, s)
}

export async function memoryRevisions(ctx: Ctx, t: MemTarget) {
  const revs = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => listRevisions(tx, ctx.deps.env.masterKey, where(t)))
  const who = await whoMap(ctx, revs.map((r) => r.by))
  return revs.map((r) => ({ revision: r.revision, at: r.at, by: plain(who(r.by)), count: r.count }))
}

export async function restoreMemory(ctx: Ctx, t: MemTarget, revision: number, baseRevision: number) {
  if (!t.canEdit) throw new ORPCError('FORBIDDEN', { message: 'Cần quyền owner hoặc admin space để khôi phục' })
  const s = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => restoreRevision(tx, ctx.deps.env.masterKey, { ...where(t), revision, baseRevision, by: `user:${ctx.user.id}` })).catch(rpcMemoryError)
  await changed(ctx, t, s.revision)
  return view(ctx, t, s)
}

export async function openWorkList(ctx: Ctx, t: MemTarget) {
  const items = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => listOpenWork(tx, ctx.deps.env.masterKey, { spaceId: t.spaceId, botId: t.botId!, userId: ctx.user.id }))
  return { canEdit: t.canEdit, items: items.map((w) => ({ id: w.id, title: w.title, note: w.note, state: w.state, createdAt: w.createdAt, doneAt: w.doneAt, dueAt: w.dueAt, mine: w.userId === ctx.user.id })) }
}

export async function openWorkChange(ctx: Ctx, t: MemTarget, p: { id: string; state?: 'open' | 'done'; remove?: boolean }) {
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const at = { spaceId: t.spaceId, botId: t.botId!, userId: ctx.user.id, id: p.id }
    if (!t.canEdit) {
      // GĐ 4: người của việc tự đóng, mở lại được dù không điều khiển bot; không thì dòng "Bot còn nợ bạn" không bao giờ đóng được.
      const [w] = p.remove ? [] : await tx.select({ userId: schema.openWork.userId }).from(schema.openWork).where(and(eq(schema.openWork.id, p.id), eq(schema.openWork.botId, t.botId!)))
      if (w?.userId !== ctx.user.id) throw new ORPCError('FORBIDDEN', { message: 'Cần quyền điều khiển bot để sửa việc' })
    }
    if (p.remove) await deleteOpenWork(tx, at)
    else await setOpenWorkState(tx, { ...at, state: p.state! })
  }).catch(rpcMemoryError)
  // Việc đã đóng, mở lại hay xoá thì thông báo trễ hẹn của nó hết nghĩa.
  await resolveNotificationExact(ctx.deps.systemDb, { orgId: ctx.tenant.orgId, dedupeKey: `promise:${p.id}` })
  await changed(ctx, t, null)
  return { ok: true as const }
}

export async function openWorkSave(ctx: Ctx, t: MemTarget, p: { id?: string; title?: string; note?: string | null }) {
  if (!t.canEdit) throw new ORPCError('FORBIDDEN', { message: 'Cần quyền điều khiển bot để sửa việc' })
  const r = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => upsertOpenWork(tx, ctx.deps.env.masterKey, { spaceId: t.spaceId, botId: t.botId!, userId: ctx.user.id, id: p.id, title: p.title, note: p.note })).catch(rpcMemoryError)
  await changed(ctx, t, null)
  return r
}

export { changed as memoryChanged, changed, rpcMemoryError }
