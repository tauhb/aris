// Nhật ký memory, hoàn tác theo lô, "Cần xem", "Đã quên" (NC7). Đọc ghi bằng appDb trong withTenant (RLS) như memory.ts; không log nội dung.
import { ORPCError } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import { issueOf, closeStaleSuggestions, listChanges, listSuggestions, MemoryError, memoryDocumentOf, readMemory, resolveSuggestion, schema, undoBatch, withTenant, writeMemory, type MemoryItem, type UndoDoc } from '@aris/db'
import { canEditItem, changed, plain, rpcMemoryError, view, where, whoMap, type Ctx, type MemTarget } from './memory.ts'

const side = (i?: { text: string; exp?: string }) => (i ? { text: i.text, ...(i.exp ? { exp: i.exp } : {}) } : null)

export async function memoryChanges(ctx: Ctx, t: MemTarget, p: { before?: Date; limit?: number }) {
  const batches = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => listChanges(tx, ctx.deps.env.masterKey, { ...where(t), before: p.before, limit: p.limit ?? 30 }))
  const who = await whoMap(ctx, batches.map((b) => b.actor))
  return batches.map((b) => ({
    batchId: b.batchId, at: b.at, source: b.source, by: plain(who(b.actor)), undone: b.undone,
    ops: b.ops.map((o) => ({ kind: o.kind, itemId: o.itemId, before: side(o.body.before), after: side(o.body.after), ...(o.body.reason ? { reason: o.body.reason } : {}), ...(issueOf(o.body) ? { issue: issueOf(o.body) } : {}) })),
  }))
}

/**
 * Hoàn tác cả lô qua mọi sổ của lô mà người gọi đủ quyền (lô forget_topic có thể chạm cả sổ riêng và sổ chung):
 * sổ chung cần owner/admin space, sổ riêng chỉ người của sổ. Sổ đang xem mà không đủ quyền thì FORBIDDEN; sổ khác không đủ quyền thì bỏ qua (skipped).
 * Trả view của sổ đang xem, đã làm mới.
 */
export async function undoMemoryBatch(ctx: Ctx, t: MemTarget, batchId: string) {
  if (t.scope === 'shared' && !t.canEdit) throw new ORPCError('FORBIDDEN', { message: 'Cần quyền owner hoặc admin space để hoàn tác' })
  const master = ctx.deps.env.masterKey
  const adminOf = new Map<string, boolean>()
  const canUndo = async (d: UndoDoc) => {
    if (d.scope === 'bot') return d.userId === ctx.user.id
    if (!adminOf.has(d.spaceId)) {
      const [m] = await ctx.deps.systemDb.select({ role: schema.spaceMember.role }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, d.spaceId), eq(schema.spaceMember.userId, ctx.user.id)))
      adminOf.set(d.spaceId, m?.role === 'owner' || m?.role === 'admin')
    }
    return adminOf.get(d.spaceId)!
  }
  const out = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const doc = await memoryDocumentOf(tx, where(t))
    if (!doc) throw new MemoryError('NOT_FOUND', 'không có lô này')
    const r = await undoBatch(tx, master, { batchId, by: `user:${ctx.user.id}`, canUndo })
    const mine = r.books.find((b) => b.documentId === doc.id)?.state ?? await readMemory(tx, master, where(t))
    return { undone: r.undone, skipped: r.skipped, books: r.books, mine }
  }).catch(rpcMemoryError)
  // Báo web và runtime cho mọi sổ thực sự được ghi (không chỉ sổ đang xem).
  for (const b of out.books) {
    if (!b.state) continue
    const target: MemTarget = b.scope === 'shared'
      ? { scope: 'shared', spaceId: t.spaceId, spaceName: t.spaceName, canEdit: true }
      : { scope: 'bot', botId: b.botId!, userId: ctx.user.id, spaceId: t.spaceId, spaceName: t.spaceName, canEdit: true }
    await changed(ctx, target, b.state.revision)
  }
  return { view: await view(ctx, t, out.mine), undone: out.undone, skipped: out.skipped }
}

/**
 * Đề xuất đang chờ. Đề xuất mà mục giữ đã mất hoặc mọi mục bỏ đã mất thì đóng ('stale') trong cùng giao dịch, để số ở cột khớp danh sách
 * (writeMemory đã đóng khi xoá mục; đây là lưới cho dòng cũ). Vẫn lọc ở dưới cho chắc.
 */
export async function memorySuggestions(ctx: Ctx, t: MemTarget) {
  const { list, state } = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const state = await readMemory(tx, ctx.deps.env.masterKey, where(t))
    const doc = await memoryDocumentOf(tx, where(t))
    if (doc) await closeStaleSuggestions(tx, doc.id, state.items.map((i) => i.id))
    return { list: await listSuggestions(tx, ctx.deps.env.masterKey, where(t)), state }
  })
  const byId = new Map(state.items.map((i) => [i.id, i]))
  const who = await whoMap(ctx, state.items.map((i) => i.by))
  const card = (i: MemoryItem) => ({ id: i.id, text: i.text, by: plain(who(i.by)), at: i.at ? new Date(i.at) : null })
  return list.flatMap((s) => {
    const keep = byId.get(s.keep)
    const drop = s.drop.map((id) => byId.get(id)).filter((i): i is MemoryItem => !!i)
    return keep && drop.length ? [{ id: s.id, keep: card(keep), drop: drop.map(card), reason: s.reason, issue: s.issue }] : []
  })
}

export async function resolveMemorySuggestion(ctx: Ctx, t: MemTarget, id: string, action: 'drop' | 'keep_both') {
  const master = ctx.deps.env.masterKey
  const state = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const doc = await memoryDocumentOf(tx, where(t))
    if (!doc) throw new MemoryError('NOT_FOUND', 'không còn đề xuất này')
    const cur = await readMemory(tx, master, where(t))
    const s = (await listSuggestions(tx, master, where(t))).find((x) => x.id === id)
    if (!s) throw new MemoryError('NOT_FOUND', 'không còn đề xuất này')
    const who = await whoMap(ctx, cur.items.map((i) => i.by))
    for (const d of cur.items.filter((i) => s.drop.includes(i.id))) {
      if (!canEditItem(ctx, t, who(d.by))) throw new ORPCError('FORBIDDEN', { message: 'Chỉ owner/admin space sửa hoặc xoá được mục của người khác' })
    }
    const r = await resolveSuggestion(tx, master, { id, documentId: doc.id, action, by: `user:${ctx.user.id}` })
    return r.state ?? cur
  }).catch(rpcMemoryError)
  if (action === 'drop') await changed(ctx, t, state.revision)
  return view(ctx, t, state)
}

export async function unforgetMemory(ctx: Ctx, t: MemTarget, id: string) {
  const master = ctx.deps.env.masterKey
  const s = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const cur = await readMemory(tx, master, where(t))
    const f = cur.forgotten.find((x) => x.id === id)
    if (!f) throw new MemoryError('NOT_FOUND', 'không còn dòng này')
    const who = await whoMap(ctx, [f.by])
    if (!canEditItem(ctx, t, who(f.by))) throw new ORPCError('FORBIDDEN', { message: 'Chỉ owner/admin space hoặc người bảo quên gỡ được dòng này' })
    return writeMemory(tx, master, { ...where(t), by: `user:${ctx.user.id}`, change: (items, forgotten) => ({ items, forgotten: forgotten.filter((x) => x.id !== id) }) })
  }).catch(rpcMemoryError)
  await changed(ctx, t, s.revision)
  return view(ctx, t, s)
}
