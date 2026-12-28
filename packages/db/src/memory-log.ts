// Nhật ký sửa memory (NC7): so sổ trước/sau thành từng thao tác và ghi vào memory_change trong cùng giao dịch của writeMemory.
import { seal } from './crypto.ts'
import { memoryChange } from './schema/app.ts'
import type { ForgottenTopic, MemoryItem } from './memory.ts'
import type { Tx } from './tenant.ts'

export type ChangeSource = 'user' | 'bot' | 'review' | 'forget' | 'sweep' | 'expire' | 'undo'
export type ChangeKind = 'add' | 'edit' | 'remove' | 'forget_add' | 'forget_remove' | 'suggest'
/** Dòng "Đã quên" ghi dạng MemoryItem với text là chủ đề. */
/** `loai`: tên và giá trị cũ của `issue` trong dòng đã ghi, chỉ đọc qua issueOf. */
export type MemoryIssue = 'duplicate' | 'conflict'
export const issueOf = (b: ChangeBody): MemoryIssue | undefined => b.issue ?? (b.loai === 'trung' ? 'duplicate' : b.loai === 'mau_thuan' ? 'conflict' : undefined)
export interface ChangeBody { before?: MemoryItem; after?: MemoryItem; reason?: string; issue?: MemoryIssue; loai?: 'trung' | 'mau_thuan'; keep?: string; drop?: string[] }
export interface ChangeOp { kind: Exclude<ChangeKind, 'suggest'>; itemId: string; before?: MemoryItem; after?: MemoryItem }
/** Ghi chú theo id mục; `keep` là mục được giữ khi dọn đêm bỏ mục này (để hoàn tác ghi khoá cặp, spec 8). */
export type ChangeNotes = Record<string, { reason?: string; issue?: MemoryIssue; keep?: string }>

export const changeAad = (id: string, spaceId: string) => `memory_change:${id}:${spaceId}`

/** Nguồn mặc định theo người ghi: 'user:' → user, 'bot:' → bot, 'review:' → review; khác (system) → user. */
export function sourceOf(by: string): ChangeSource {
  if (by.startsWith('bot:')) return 'bot'
  if (by.startsWith('review:')) return 'review'
  return 'user'
}

const topicItem = (f: ForgottenTopic): MemoryItem => ({ id: f.id, text: f.topic, ...(f.by && f.at ? { by: f.by, at: f.at } : {}) })
const sameExp = (a?: string, b?: string) => (a ?? null) === (b ?? null)

/** Thao tác từ sổ trước sang sổ sau: xoá, sửa (nội dung hoặc hạn), thêm, rồi gỡ và thêm dòng "Đã quên". */
export function diffMemory(before: { items: MemoryItem[]; forgotten: ForgottenTopic[] }, after: { items: MemoryItem[]; forgotten: ForgottenTopic[] }): ChangeOp[] {
  const ops: ChangeOp[] = []
  const was = new Map(before.items.map((i) => [i.id, i]))
  const now = new Set(after.items.map((i) => i.id))
  for (const i of before.items) if (!now.has(i.id)) ops.push({ kind: 'remove', itemId: i.id, before: i })
  for (const i of after.items) {
    const p = was.get(i.id)
    if (!p) ops.push({ kind: 'add', itemId: i.id, after: i })
    else if (p.text !== i.text || !sameExp(p.exp, i.exp)) ops.push({ kind: 'edit', itemId: i.id, before: p, after: i })
  }
  const fWas = new Set(before.forgotten.map((f) => f.id)), fNow = new Set(after.forgotten.map((f) => f.id))
  for (const f of before.forgotten) if (!fNow.has(f.id)) ops.push({ kind: 'forget_remove', itemId: f.id, before: topicItem(f) })
  for (const f of after.forgotten) if (!fWas.has(f.id)) ops.push({ kind: 'forget_add', itemId: f.id, after: topicItem(f) })
  return ops
}

/** Ghi các thao tác của một lần ghi; thân mã hoá bằng khoá space. Không có thao tác thì không ghi gì. */
export async function logChanges(tx: Tx, key: Buffer, p: {
  orgId: string; spaceId: string; documentId: string; revision: number; batchId: string; source: ChangeSource; actor: string; ops: ChangeOp[]; reason?: string; notes?: ChangeNotes
}): Promise<void> {
  if (!p.ops.length) return
  const rows = p.ops.map((o, pos) => {
    const id = crypto.randomUUID()
    const note = p.notes?.[o.itemId]
    const reason = note?.reason ?? p.reason
    const body: ChangeBody = { ...(o.before ? { before: o.before } : {}), ...(o.after ? { after: o.after } : {}), ...(reason ? { reason } : {}), ...(note?.issue ? { issue: note.issue } : {}), ...(note?.keep ? { keep: note.keep } : {}) }
    return { id, orgId: p.orgId, spaceId: p.spaceId, documentId: p.documentId, batchId: p.batchId, pos, revision: p.revision, source: p.source, actor: p.actor, kind: o.kind, itemId: o.itemId, body: seal(key, JSON.stringify(body), changeAad(id, p.spaceId)) }
  })
  await tx.insert(memoryChange).values(rows)
}
