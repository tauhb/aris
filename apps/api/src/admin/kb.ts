// NC6: quản trị bộ tài liệu công ty và model embedding của Kho.
import { ORPCError } from '@orpc/server'
import { and, eq, inArray, isNotNull, isNull, like, sql } from 'drizzle-orm'
import { archiveCollection, createOrgCollection, docsOnlyOffWithoutCollections, listOrgCollections, recordAudit, schema, updateCollection } from '@aris/db'
import { kbErr } from '../kb.ts'
import { adminWrite, needAdmin, tidy, type AdminCtx } from './guard.ts'

type OrgScope = { all: boolean; spaceIds: string[]; departmentIds: string[] }
const checkScope = (s: OrgScope) => {
  if (!s.all && !s.spaceIds.length && !s.departmentIds.length) throw new ORPCError('BAD_REQUEST', { message: 'Chọn phạm vi cho bộ tài liệu' })
}
type AdminTx = Parameters<Parameters<typeof adminWrite>[2]>[0]
/** Phạm vi đã bỏ trùng; space và phòng ban phải thuộc công ty. */
async function checkedScope(ctx: AdminCtx, tx: AdminTx, scope: OrgScope): Promise<OrgScope> {
  const t = tidy(scope)
  const okS = t.spaceIds.length ? (await tx.select({ id: schema.space.id }).from(schema.space).where(and(eq(schema.space.orgId, ctx.orgId), inArray(schema.space.id, t.spaceIds)))).length : 0
  const okD = t.departmentIds.length ? (await tx.select({ id: schema.department.id }).from(schema.department).where(and(eq(schema.department.orgId, ctx.orgId), inArray(schema.department.id, t.departmentIds)))).length : 0
  if (okS !== t.spaceIds.length || okD !== t.departmentIds.length) throw new ORPCError('BAD_REQUEST', { message: 'Phòng ban hay space không thuộc công ty' })
  return t
}
const log = (e: unknown) => console.error('[kho] không báo được runtime:', (e as Error).message)

/** Bộ công ty còn dùng (chưa lưu trữ) của tổ chức, trong giao dịch; không có thì NOT_FOUND. */
async function orgCollection(ctx: AdminCtx, tx: Parameters<Parameters<typeof adminWrite>[2]>[0], id: string) {
  const [c] = await tx.select({ id: schema.kbCollection.id, required: schema.kbCollection.required }).from(schema.kbCollection)
    .where(and(eq(schema.kbCollection.id, id), eq(schema.kbCollection.orgId, ctx.orgId), eq(schema.kbCollection.scope, 'org'), isNull(schema.kbCollection.archivedAt)))
  if (!c) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bộ tài liệu' })
  return c
}

export async function adminKbList(ctx: AdminCtx) {
  needAdmin(ctx)
  return (await listOrgCollections(ctx.deps.systemDb, ctx.orgId)).map((c) => ({ ...c, canEdit: true, canArchive: true }))
}

export async function adminKbCreate(ctx: AdminCtx, input: { name: string; description?: string; forGuests?: boolean; showSourcesToGuests?: boolean; required?: boolean; scope: OrgScope }) {
  needAdmin(ctx)
  checkScope(input.scope)
  let created: { id: string }
  try {
    created = await adminWrite(ctx, (r: { id: string }) => ({ action: 'org.kb_create', targetKind: 'kb_collection', targetId: r.id, detail: { name: input.name } }),
      async (tx) => createOrgCollection(tx, { orgId: ctx.orgId, name: input.name, description: input.description, forGuests: input.forGuests, showSourcesToGuests: input.showSourcesToGuests, required: input.required, orgScope: await checkedScope(ctx, tx, input.scope), createdBy: ctx.user.id }))
  } catch (e) { kbErr(e) }
  // NC6b: bộ bắt buộc áp cho mọi bot trong phạm vi: bật ngay khi tạo thì cập nhật persona mọi bot chưa lưu trữ.
  if (input.required) {
    const all = await ctx.deps.systemDb.select({ id: schema.bot.id }).from(schema.bot).where(and(eq(schema.bot.orgId, ctx.orgId), isNull(schema.bot.archivedAt)))
    for (const b of all) await ctx.deps.runtime.botUpdated(b.id).catch(log)
  }
  return created
}

export async function adminKbUpdate(ctx: AdminCtx, input: { id: string; name?: string; description?: string; forGuests?: boolean; showSourcesToGuests?: boolean; required?: boolean; scope?: OrgScope }) {
  needAdmin(ctx)
  if (input.scope) checkScope(input.scope)
  let bots: string[] = []
  try {
    bots = await adminWrite(ctx, { action: 'org.kb_update', targetKind: 'kb_collection', targetId: input.id, detail: {} }, async (tx) => {
      await orgCollection(ctx, tx, input.id)
      await updateCollection(tx, input.id, { name: input.name, description: input.description, forGuests: input.forGuests, showSourcesToGuests: input.showSourcesToGuests, required: input.required, orgScope: input.scope && await checkedScope(ctx, tx, input.scope) })
      return (await tx.select({ b: schema.botKbCollection.botId }).from(schema.botKbCollection).where(eq(schema.botKbCollection.collectionId, input.id))).map((r) => r.b)
    })
  } catch (e) { kbErr(e) }
  // Tên, mô tả, "cho khách" nằm trong persona của bot đang dùng bộ.
  // NC6b: bộ bắt buộc áp cho mọi bot trong phạm vi (không có dòng gán): đổi cờ thì cập nhật persona mọi bot, bỏ cờ thì tắt docs-only ở bot hết bộ.
  if (input.required !== undefined) {
    if (!input.required) bots = [...bots, ...await docsOnlyOffWithoutCollections(ctx.deps.systemDb, ctx.orgId)]
    const all = await ctx.deps.systemDb.select({ id: schema.bot.id }).from(schema.bot).where(and(eq(schema.bot.orgId, ctx.orgId), isNull(schema.bot.archivedAt)))
    bots = [...bots, ...all.map((b) => b.id)]
  }
  for (const b of new Set(bots)) await ctx.deps.runtime.botUpdated(b).catch(log)
  return { ok: true as const }
}

export async function adminKbArchive(ctx: AdminCtx, input: { id: string }) {
  needAdmin(ctx)
  let bots: string[] = []
  let wasRequired = false
  try {
    const r = await adminWrite(ctx, { action: 'org.kb_archive', targetKind: 'kb_collection', targetId: input.id, detail: {} }, async (tx) => {
      const col = await orgCollection(ctx, tx, input.id)
      const using = (await tx.select({ b: schema.botKbCollection.botId }).from(schema.botKbCollection).where(eq(schema.botKbCollection.collectionId, input.id))).map((r) => r.b)
      const { docsOnlyOff } = await archiveCollection(tx, input.id)
      return { bots: [...docsOnlyOff, ...using], required: !!col.required }
    })
    bots = r.bots; wasRequired = r.required
  } catch (e) { kbErr(e) }
  // NC6b: bộ bắt buộc áp cho mọi bot không qua dòng gán: lưu trữ cũng là bỏ bộ, nên tắt docs-only ở bot hết bộ và cập nhật persona mọi bot.
  if (wasRequired) {
    bots = [...bots, ...await docsOnlyOffWithoutCollections(ctx.deps.systemDb, ctx.orgId)]
    const all = await ctx.deps.systemDb.select({ id: schema.bot.id }).from(schema.bot).where(and(eq(schema.bot.orgId, ctx.orgId), isNull(schema.bot.archivedAt)))
    bots = [...bots, ...all.map((b) => b.id)]
  }
  for (const b of new Set(bots)) await ctx.deps.runtime.botUpdated(b).catch(log)
  return { ok: true as const }
}

/** Khoá công ty dùng được cho Kho: api_key có khai embeddingModel (đúng điều kiện kbEmbedder của runtime). */
async function embeddingView(ctx: AdminCtx) {
  const sys = ctx.deps.systemDb
  const creds = await sys.select({ id: schema.modelCredential.id, label: schema.modelCredential.label, model: schema.modelCredential.embeddingModel }).from(schema.modelCredential)
    .where(and(eq(schema.modelCredential.orgId, ctx.orgId), isNull(schema.modelCredential.spaceId), eq(schema.modelCredential.authKind, 'api_key'), isNotNull(schema.modelCredential.embeddingModel)))
    .orderBy(schema.modelCredential.createdAt)
  const [p] = await sys.select({ ref: schema.orgPolicy.kbEmbedding, rerank: schema.orgPolicy.kbRerank, helper: schema.orgPolicy.helperModel }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, ctx.orgId))
  const [n] = await sys.select({ n: sql<number>`count(*)::int` }).from(schema.kbChunk).where(eq(schema.kbChunk.orgId, ctx.orgId))
  return { ref: p?.ref ?? null, options: creds.map((c) => ({ ref: `${c.id}/${c.model}`, label: `${c.label} · ${c.model}` })), chunks: n?.n ?? 0, rerank: p?.rerank ?? false, helperModel: p?.helper ?? null }
}

export async function adminKbEmbeddingGet(ctx: AdminCtx) { needAdmin(ctx); return embeddingView(ctx) }

export async function adminKbEmbeddingSet(ctx: AdminCtx, input: { ref: string | null }) {
  needAdmin(ctx)
  const v = await embeddingView(ctx)
  if (input.ref && !v.options.some((o) => o.ref === input.ref)) throw new ORPCError('BAD_REQUEST', { message: 'Model này không dùng được' })
  if (input.ref) {
    // Chỉ bật khi gọi thử được và trả đúng 1.024 chiều: model sai chiều thì mọi lần nhúng đều tốn tiền mà vector bị bỏ.
    const at = input.ref.indexOf('/')
    let probe: Awaited<ReturnType<AdminCtx['deps']['runtime']['kbProbe']>>
    try { probe = await ctx.deps.runtime.kbProbe({ orgId: ctx.orgId, credentialId: input.ref.slice(0, at), model: input.ref.slice(at + 1) }) } catch (e) {
      log(e)
      throw new ORPCError('BAD_REQUEST', { message: 'Chưa gọi thử được model embedding, anh thử lại sau.' })
    }
    if (!probe.ok) throw new ORPCError('BAD_REQUEST', { message: probe.message })
  }
  await adminWrite(ctx, { action: 'org.kb_embedding', targetKind: 'org', targetId: ctx.orgId, detail: { ref: input.ref } }, async (tx) => {
    if (input.ref) {
      // Đọc lại khoá (khoá hàng) trong giao dịch: khoá vừa đổi model hay đổi loại thì không ghi.
      const at = input.ref.indexOf('/')
      const [c] = await tx.select({ m: schema.modelCredential.embeddingModel }).from(schema.modelCredential)
        .where(and(eq(schema.modelCredential.id, input.ref.slice(0, at)), eq(schema.modelCredential.orgId, ctx.orgId), isNull(schema.modelCredential.spaceId), eq(schema.modelCredential.authKind, 'api_key'))).for('update')
      if (!c?.m || c.m !== input.ref.slice(at + 1)) throw new ORPCError('BAD_REQUEST', { message: 'Model này không dùng được' })
    }
    await tx.insert(schema.orgPolicy).values({ orgId: ctx.orgId }).onConflictDoNothing()
    await tx.update(schema.orgPolicy).set({ kbEmbedding: input.ref, updatedBy: ctx.user.id, updatedAt: new Date() }).where(eq(schema.orgPolicy.orgId, ctx.orgId))
  })
  return embeddingView(ctx)
}

export async function adminKbSetRerank(ctx: AdminCtx, input: { on: boolean }) {
  needAdmin(ctx)
  await adminWrite(ctx, { action: 'org.kb_rerank', targetKind: 'org', targetId: ctx.orgId, detail: { on: input.on } }, async (tx) => {
    await tx.insert(schema.orgPolicy).values({ orgId: ctx.orgId }).onConflictDoNothing()
    const [p] = await tx.select({ h: schema.orgPolicy.helperModel }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, ctx.orgId)).for('update')
    if (input.on && !p?.h) throw new ORPCError('BAD_REQUEST', { message: 'Cần chọn Model phụ trước' })
    await tx.update(schema.orgPolicy).set({ kbRerank: input.on, updatedBy: ctx.user.id, updatedAt: new Date() }).where(eq(schema.orgPolicy.orgId, ctx.orgId))
  })
  return embeddingView(ctx)
}

export async function adminKbEmbeddingCheck(ctx: AdminCtx, input: { ref: string }) {
  needAdmin(ctx)
  const at = input.ref.indexOf('/')
  if (at < 1) throw new ORPCError('BAD_REQUEST', { message: 'Model này không dùng được' })
  return ctx.deps.runtime.kbProbe({ orgId: ctx.orgId, credentialId: input.ref.slice(0, at), model: input.ref.slice(at + 1) })
}

/**
 * models.setEmbedding: ghi model embedding của khoá. Khoá đang là model của Kho mà đổi hay bỏ model thì Kho bỏ lựa chọn (về chỉ tìm theo từ khoá),
 * ghi nhật ký: quản trị chọn lại ở thẻ "Kho kiến thức dùng", nơi có gọi thử 1.024 chiều và hỏi trước khi nạp lại mọi đoạn.
 */
export async function setCredentialEmbedding(ctx: AdminCtx, cred: { id: string; spaceId: string | null; embeddingModel: string | null }, model: string | null): Promise<void> {
  await ctx.deps.systemDb.transaction(async (tx) => {
    const [cur] = await tx.select({ m: schema.modelCredential.embeddingModel }).from(schema.modelCredential)
      .where(and(eq(schema.modelCredential.id, cred.id), eq(schema.modelCredential.orgId, ctx.orgId))).for('update')
    if (!cur) return
    await tx.update(schema.modelCredential).set({ embeddingModel: model }).where(eq(schema.modelCredential.id, cred.id))
    if (cred.spaceId !== null || cur.m === model) return
    const [p] = await tx.select({ ref: schema.orgPolicy.kbEmbedding }).from(schema.orgPolicy)
      .where(and(eq(schema.orgPolicy.orgId, ctx.orgId), like(schema.orgPolicy.kbEmbedding, `${cred.id}/%`))).for('update')
    if (!p) return
    await tx.update(schema.orgPolicy).set({ kbEmbedding: null, updatedBy: ctx.user.id, updatedAt: new Date() }).where(eq(schema.orgPolicy.orgId, ctx.orgId))
    await recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action: 'org.kb_embedding', targetKind: 'org', targetId: ctx.orgId, detail: { ref: null, previous: p.ref, reason: 'credential_model_changed' } })
  })
}
