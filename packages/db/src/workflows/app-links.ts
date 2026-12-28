// NC25b: workflow gắn vào trang App. Chủ trang gắn (ghi qua db hệ thống sau khi API kiểm quyền); thành viên chỉ đọc qua RLS.
import { and, asc, eq } from 'drizzle-orm'
import { appPage, appPageWorkflow, workflow } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { WorkflowError } from './seal.ts'

export type AppLink = typeof appPageWorkflow.$inferSelect

/** Mã ngắn: chữ thường, số, gạch ngang, 1 đến 40 ký tự, không bắt đầu hay kết thúc bằng gạch. */
export const APP_LINK_KEY = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/

/** Gắn (hoặc đổi mã của) workflow vào trang. Trang và workflow phải cùng space. Mã đã dùng cho workflow khác của trang thì CONFLICT. */
export async function linkApp(tx: Tx, p: { pageId: string; workflowId: string; key: string; addedBy: string }): Promise<AppLink> {
  if (!APP_LINK_KEY.test(p.key)) throw new WorkflowError('INVALID', 'Mã chỉ gồm chữ thường, số và gạch ngang, tối đa 40 ký tự')
  const [page] = await tx.select({ orgId: appPage.orgId, spaceId: appPage.spaceId }).from(appPage).where(eq(appPage.id, p.pageId))
  const [w] = await tx.select({ orgId: workflow.orgId, spaceId: workflow.spaceId }).from(workflow).where(eq(workflow.id, p.workflowId))
  if (!page) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy trang')
  if (!w) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy quy trình')
  if (page.spaceId !== w.spaceId || page.orgId !== w.orgId) throw new WorkflowError('INVALID', 'Quy trình phải cùng không gian với trang')
  const clash = await tx.select({ workflowId: appPageWorkflow.workflowId }).from(appPageWorkflow).where(and(eq(appPageWorkflow.pageId, p.pageId), eq(appPageWorkflow.key, p.key)))
  if (clash.some((c) => c.workflowId !== p.workflowId)) throw new WorkflowError('CONFLICT', 'Mã này đã dùng cho quy trình khác của trang')
  const [row] = await tx.insert(appPageWorkflow).values({ pageId: p.pageId, workflowId: p.workflowId, key: p.key, orgId: page.orgId, spaceId: page.spaceId, addedBy: p.addedBy })
    .onConflictDoUpdate({ target: [appPageWorkflow.pageId, appPageWorkflow.workflowId], set: { key: p.key } }).returning()
  return row!
}

/** Bỏ gắn; trả có dòng bị xoá hay không. */
export async function unlinkApp(tx: Tx, p: { pageId: string; workflowId: string }): Promise<boolean> {
  const r = await tx.delete(appPageWorkflow).where(and(eq(appPageWorkflow.pageId, p.pageId), eq(appPageWorkflow.workflowId, p.workflowId))).returning({ k: appPageWorkflow.key })
  return r.length > 0
}

/** Các workflow gắn vào trang, theo mã. */
export function appLinks(tx: Tx, pageId: string): Promise<AppLink[]> {
  return tx.select().from(appPageWorkflow).where(eq(appPageWorkflow.pageId, pageId)).orderBy(asc(appPageWorkflow.key))
}

/** Một workflow gắn theo mã của trang, hoặc null. */
export async function appLinkByKey(tx: Tx, p: { pageId: string; key: string }): Promise<AppLink | null> {
  const [r] = await tx.select().from(appPageWorkflow).where(and(eq(appPageWorkflow.pageId, p.pageId), eq(appPageWorkflow.key, p.key)))
  return r ?? null
}
