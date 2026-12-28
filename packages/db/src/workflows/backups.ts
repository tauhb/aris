// NC24: bản sao nháp trước khi bot sửa. aris_app chỉ đọc; ghi và xoá chạy trên tx của hệ thống (runtime).
import { and, desc, eq, inArray } from 'drizzle-orm'
import { workflowDraftBackup } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { lockWorkflow, saveWorkflowDraft, type WorkflowRow } from './crud.ts'
import { WorkflowError } from './seal.ts'

export type BackupRow = typeof workflowDraftBackup.$inferSelect
const KEEP = 10

/** Khoá workflow rồi chép nháp và revision của dòng vừa khoá (không tin `p.workflow` đã cũ), giữ KEEP bản mới nhất. */
export async function saveBackup(tx: Tx, p: { workflow: WorkflowRow; botId: string; byUserId: string }): Promise<{ id: string }> {
  const w = await lockWorkflow(tx, p.workflow.id)
  const [row] = await tx.insert(workflowDraftBackup).values({ orgId: w.orgId, spaceId: w.spaceId, workflowId: w.id, graph: w.draft, revision: w.draftRevision, botId: p.botId, byUserId: p.byUserId }).returning({ id: workflowDraftBackup.id })
  const old = await tx.select({ id: workflowDraftBackup.id }).from(workflowDraftBackup).where(eq(workflowDraftBackup.workflowId, w.id))
    .orderBy(desc(workflowDraftBackup.revision), desc(workflowDraftBackup.createdAt), desc(workflowDraftBackup.id)).offset(KEEP)
  if (old.length) await tx.delete(workflowDraftBackup).where(inArray(workflowDraftBackup.id, old.map((o) => o.id)))
  return { id: row!.id }
}

export async function listBackups(tx: Tx, workflowId: string): Promise<BackupRow[]> {
  return tx.select().from(workflowDraftBackup).where(eq(workflowDraftBackup.workflowId, workflowId))
    .orderBy(desc(workflowDraftBackup.revision), desc(workflowDraftBackup.createdAt), desc(workflowDraftBackup.id))
}

/** Khoá workflow rồi chép graph của bản sao vào nháp. `revision` là revision nháp người gọi đang thấy; lệch thì STALE (không đổi gì). */
export async function restoreBackup(tx: Tx, p: { id: string; workflowId: string; revision: number }): Promise<{ revision: number }> {
  await lockWorkflow(tx, p.workflowId)
  const [b] = await tx.select().from(workflowDraftBackup).where(and(eq(workflowDraftBackup.id, p.id), eq(workflowDraftBackup.workflowId, p.workflowId)))
  if (!b) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy bản sao')
  const r = await saveWorkflowDraft(tx, { id: p.workflowId, graph: b.graph, revision: p.revision })
  await tx.update(workflowDraftBackup).set({ restoredAt: new Date() }).where(eq(workflowDraftBackup.id, b.id))
  return r
}
