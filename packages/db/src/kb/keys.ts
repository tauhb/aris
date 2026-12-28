// Khoá và AAD của Kho theo chỗ ở bộ: bộ space dùng khoá space, bộ công ty dùng khoá công ty (như skill công ty).
import type { Db } from '../client.ts'
import { spaceKeyOf } from '../memory.ts'
import { orgKeyFor } from '../org-key.ts'
import type { Tx } from '../tenant.ts'

export type KbSeat = { scope: 'space'; orgId: string; spaceId: string } | { scope: 'org'; orgId: string }
export const seatOf = (c: { scope: 'space' | 'org'; orgId: string; spaceId: string | null }): KbSeat =>
  c.scope === 'org' ? { scope: 'org', orgId: c.orgId } : { scope: 'space', orgId: c.orgId, spaceId: c.spaceId! }
const tail = (s: KbSeat) => (s.scope === 'org' ? `org:${s.orgId}` : s.spaceId)
export const chunkAad = (id: string, s: KbSeat) => `kb_chunk:${id}:${tail(s)}`
export const sourceAad = (id: string, s: KbSeat) => `kb_source:${id}:${tail(s)}`
export const factAad = (id: string, field: 'question' | 'expected' | 'keywords' | 'reason', s: KbSeat) => `kb_fact:${id}:${field}:${tail(s)}`
export const syncSecretAad = (id: string, s: KbSeat) => `kb_sync:${id}:${tail(s)}`
export const pageAad = (id: string, s: KbSeat) => `kb_page:${id}:${tail(s)}`
export const revisionAad = (id: string, s: KbSeat) => `kb_page_revision:${id}:${tail(s)}`
export const proposalAad = (id: string, s: KbSeat) => `kb_page_proposal:${id}:${tail(s)}`
export const issueAad = (id: string, s: KbSeat) => `kb_lint_issue:${id}:${tail(s)}`
export const queryAad = (id: string, spaceId: string) => `kb_search_log:${id}:${spaceId}`
export async function kbKey(tx: Tx | Db, master: Buffer, s: KbSeat): Promise<Buffer> {
  return s.scope === 'org' ? orgKeyFor(tx, master, s.orgId) : spaceKeyOf(tx as Tx, master, s.spaceId)
}
