// NC24: RPC workflows.export / importFile / templates / backups.* (tệp, mẫu, bản sao nháp). Chạy dưới withTenant như rpc.ts, trừ hoàn tác bản sao
// (aris_app chỉ SELECT bảng bản sao nên ghi bằng db hệ thống, sau khi tự kiểm space, tổ chức và trạng thái lưu trữ trong cùng giao dịch khoá).
import { ORPCError } from '@orpc/server'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { applyPicks, fromFile, needKindAt, suggestPicks, toFile, WorkflowFileError, type FileNames, type PickKind, type WorkflowNeed } from '@aris/contracts/workflow-file'
import { WORKFLOW_TEMPLATES } from '@aris/contracts/workflow-templates'
import { createWorkflow, getVersion, listBackups, listTables, lockWorkflow, recordAudit, renameWorkflow, restoreBackup, schema, WorkflowError, type Tx } from '@aris/db'
import { spaceOf } from '../approvals.ts'
import { connectorOptionsW, guard, retryDeadlock, tx_, visible, type Ctx } from './rpc.ts'

type Opt = { id: string; name: string }
type Options = Record<PickKind, Opt[]>

/** Mọi thứ trong space mà người gọi thấy: để tra tên lúc xuất, gợi ý và kiểm lựa chọn lúc nhập. */
async function spaceOptions(c: Ctx, tx: Tx, spaceId: string) {
  const bots = await tx.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot)
    .where(and(eq(schema.bot.spaceId, spaceId), isNull(schema.bot.archivedAt), isNull(schema.bot.deletedAt)))
  const tables = await listTables(tx, spaceId, { archived: false })
  // Kênh theo quy tắc hộp thư (người nối hoặc người trực), như lúc bật workflow.
  const channels = await tx.select({ id: schema.channel.id, name: schema.channel.name }).from(schema.channel)
    .where(and(eq(schema.channel.spaceId, spaceId), sql`${schema.channel.id} in (select aris_channel_ids())`))
  const connectors = (await connectorOptionsW(c, { spaceId })).map((o) => ({ id: o.connectorId, name: o.label }))
  const people = await c.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.spaceMember)
    .innerJoin(schema.user, eq(schema.user.id, schema.spaceMember.userId)).where(eq(schema.spaceMember.spaceId, spaceId))
  // Workflow con có thể chọn: cùng space, chưa lưu trữ (kiểm đúng kiểu Được gọi, đang bật khi xuất bản, ở Task API sau).
  const workflows = await tx.select({ id: schema.workflow.id, name: schema.workflow.name }).from(schema.workflow)
    .where(and(eq(schema.workflow.spaceId, spaceId), isNull(schema.workflow.archivedAt)))
  const options: Options = { bot: bots, table: tables.map((t) => ({ id: t.id, name: t.name })), channel: channels, connector: connectors, person: people, workflow: workflows }
  return { options, tables }
}

const dict = (xs: Opt[]): Record<string, string> => Object.fromEntries(xs.map((x) => [x.id, x.name]))
const slug = (n: string) => n.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'quy-trinh'

export async function exportW(c: Ctx, input: { id: string; versionId?: string | undefined }) {
  const { w, graph, names } = await guard(tx_(c, async (tx) => {
    const w = await visible(tx, input.id)
    let graph = w.draft
    if (input.versionId !== undefined) {
      const v = await getVersion(tx, input.versionId)
      if (v.workflowId !== w.id) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy phiên bản')
      graph = v.graph
    }
    const { options, tables } = await spaceOptions(c, tx, w.spaceId)
    const names: FileNames = { ...Object.fromEntries(Object.entries(options).map(([k, v]) => [k, dict(v)])) as FileNames, column: {}, option: {}, columnType: {} }
    // Bảng đã lưu trữ vẫn có thể được đồ nhắc tới: nạp cả để cột ra tên chứ không lộ mã.
    for (const t of [...tables, ...await listTables(tx, w.spaceId, { archived: true })]) for (const col of t.columns) {
      names.column![col.id] = col.name
      names.columnType![col.id] = col.type
      for (const o of col.select?.options ?? []) names.option![o.id] = o.label
    }
    return { w, graph, names }
  }))
  const warnings: string[] = []
  const file = await Promise.resolve().then(() => toFile(graph, names, { name: w.name, description: w.description ?? '' }, warnings)).catch(badFile)
  return { filename: `${slug(w.name)}.aris-workflow.json`, file, warnings }
}

const badFile = (e: unknown): never => {
  if (e instanceof WorkflowFileError) throw new ORPCError('BAD_REQUEST', { message: e.message, data: { code: 'INVALID' } })
  throw e
}

export async function importFileW(c: Ctx, input: { spaceId: string; file?: string | undefined; template?: string | undefined; dryRun?: boolean | undefined; picks?: Array<{ need: number; id: string }> | undefined }) {
  await spaceOf(c, input.spaceId)
  let parsed: ReturnType<typeof fromFile>
  try {
    if (input.template !== undefined) {
      const t = WORKFLOW_TEMPLATES.find((x) => x.id === input.template)
      if (!t) throw new ORPCError('BAD_REQUEST', { message: 'Không có mẫu này', data: { code: 'INVALID' } })
      parsed = fromFile(t.file)
    } else parsed = fromFile(input.file ?? '')
  } catch (e) { return badFile(e) }
  const { graph: g0, needs } = parsed

  const out = await guard(tx_(c, async (tx) => {
    const { options, tables } = await spaceOptions(c, tx, input.spaceId)
    const suggestions = suggestPicks(needs, options)
    const warnings: string[] = []
    const applied: number[] = []
    const valid: Array<{ stepId: string; path: string; id: string; kind: PickKind }> = []
    for (const p of input.picks ?? []) {
      const need = needs[p.need]
      const step = need && g0.steps.find((s) => s.id === need.stepId)
      const kind = step && need ? needKindAt(step, need.path, need.kind) : null
      const label = need?.name || 'chỗ trống'
      if (!need || !step || !kind || kind !== need.kind || !options[kind].some((o) => o.id === p.id) || applied.includes(p.need)) {
        warnings.push(`Bỏ qua lựa chọn cho "${label}": không dùng được trong space này`)
        continue
      }
      applied.push(p.need)
      valid.push({ stepId: need.stepId, path: need.path, id: p.id, kind })
    }
    const cols = new Map(tables.map((t) => [t.id, t.columns.filter((col) => !col.archived).map((col) => ({ id: col.id, name: col.name, ...(col.select ? { options: col.select.options.map((o) => ({ id: o.id, label: o.label })) } : {}) }))]))
    const bound = valid.length ? applyPicks(g0, valid, (tid) => cols.get(tid) ?? []) : { graph: g0, warnings: [] as string[] }
    warnings.push(...bound.warnings)
    if (input.dryRun) return { id: null, needs, suggestions, applied, warnings, name: parsed.name }
    const w = await createWorkflow(tx, { orgId: c.orgId, spaceId: input.spaceId, userId: c.user.id, name: parsed.name, graph: bound.graph })
    if (parsed.description.trim()) await renameWorkflow(tx, { id: w.id, description: parsed.description })
    return { id: w.id as string | null, needs, suggestions, applied, warnings, name: w.name }
  }))
  if (out.id) {
    const id = out.id
    await c.deps.systemDb.transaction((tx) => recordAudit(tx, { orgId: c.orgId, actorUserId: c.user.id, action: 'workflows.create', targetKind: 'workflow', targetId: id, detail: { spaceId: input.spaceId, name: out.name, imported: true } }))
  }
  const { name: _name, ...res } = out
  return res
}

export function templatesW() {
  return WORKFLOW_TEMPLATES.map((t) => ({
    id: t.id, name: t.name, description: t.description, stepCount: t.file.graph.steps.length, needs: t.file.needs.filter((n: WorkflowNeed) => n.kind !== 'column').map((n: WorkflowNeed) => ({ ...n, stepName: t.file.graph.steps.find((x) => x.id === n.stepId)?.name ?? '' })),
  }))
}

export async function backupsListW(c: Ctx, input: { id: string }) {
  const rows = await guard(tx_(c, async (tx) => { await visible(tx, input.id); return listBackups(tx, input.id) }))
  const ids = [...new Set(rows.map((r) => r.byUserId))]
  const users = ids.length ? await c.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(sql`${schema.user.id} in ${ids}`) : []
  const nameOf = new Map(users.map((u) => [u.id, u.name]))
  return rows.map((r) => ({
    id: r.id, revision: r.revision, createdAt: r.createdAt.toISOString(), restoredAt: r.restoredAt ? r.restoredAt.toISOString() : null,
    botId: r.botId, by: { id: r.byUserId, name: nameOf.get(r.byUserId) ?? 'Người đã rời' }, graph: r.graph,
  }))
}

/** Hoàn tác về một bản sao. Db hệ thống: tự kiểm tổ chức, thành viên space (mọi thành viên sửa được nháp như saveDraft) và chưa lưu trữ sau khi khoá dòng. */
export async function backupsRestoreW(c: Ctx, input: { id: string; backupId: string; revision: number }) {
  return guard(retryDeadlock(() => c.deps.systemDb.transaction(async (tx) => {
    const w = await lockWorkflow(tx, input.id)
    const [m] = await tx.select({ u: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, w.spaceId), eq(schema.spaceMember.userId, c.user.id)))
    if (w.orgId !== c.orgId || !m) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy quy trình')
    if (w.archivedAt) throw new WorkflowError('CONFLICT', 'Quy trình đã lưu trữ, không sửa được')
    const r = await restoreBackup(tx, { id: input.backupId, workflowId: w.id, revision: input.revision })
    await recordAudit(tx, { orgId: c.orgId, actorUserId: c.user.id, action: 'workflows.restore_draft', targetKind: 'workflow', targetId: w.id, detail: { backupId: input.backupId, revision: r.revision } })
    return r
  })))
}
