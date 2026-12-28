// Kiểm thao tác model phụ trả về khi dọn mục trùng và mâu thuẫn (NC7, spec 7.3). Thao tác sai bị bỏ riêng.
import type { MemoryItem } from '@aris/db'

export const SWEEP_LIMITS = { ops: 10, reason: 300 } as const
export interface SweepOp { giu: string; bo: string[]; issue: 'duplicate' | 'conflict'; ly_do: string }

/** Cùng khuôn `{"ops":[…]}` với lượt rà memory nên dùng chung hàm đọc. */
export { parseOps as parseSweepOps } from '../memory-review/ops.ts'

const idOf = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/^\[|\]$/g, '') : '')

/** id phải tồn tại, `giu` không nằm trong `bo`, mỗi id chỉ xuất hiện một lần trên mọi thao tác, tối đa 10 thao tác. */
export function checkSweepOps(raw: unknown[], items: MemoryItem[]): { ops: SweepOp[]; dropped: Array<{ op: unknown; why: string }> } {
  const ids = new Set(items.map((i) => i.id))
  const seen = new Set<string>()
  const ops: SweepOp[] = []
  const dropped: Array<{ op: unknown; why: string }> = []
  for (const op of raw) {
    const bad = (why: string) => { dropped.push({ op, why }) }
    if (ops.length >= SWEEP_LIMITS.ops) { bad('quá 10 thao tác'); continue }
    const r = (op ?? {}) as { giu?: unknown; bo?: unknown; loai?: unknown; ly_do?: unknown }
    const giu = idOf(r.giu)
    const bo = Array.isArray(r.bo) ? r.bo.map(idOf) : []
    if (bo.includes(giu) && giu) { bad('giữ nằm trong bỏ'); continue }
    if (!giu || !ids.has(giu)) { bad('không có mục giữ'); continue }
    if (!bo.length || bo.some((x) => !ids.has(x))) { bad('không có mục bỏ'); continue }
    const all = [giu, ...bo]
    if (new Set(all).size !== all.length || all.some((x) => seen.has(x))) { bad('id lặp'); continue }
    if (r.loai !== 'trung' && r.loai !== 'mau_thuan') { bad('loại lạ'); continue }
    for (const x of all) seen.add(x)
    const ly_do = typeof r.ly_do === 'string' ? r.ly_do.replace(/\s+/g, ' ').trim().slice(0, SWEEP_LIMITS.reason) : ''
    ops.push({ giu, bo, issue: r.loai === 'trung' ? 'duplicate' : 'conflict', ly_do })
  }
  return { ops, dropped }
}

/** Mục do bot hay tự nhớ ghi (dọn đêm được tự xoá); mục người dặn thì không. */
export const botWritten = (by?: string) => !!by && (by.startsWith('bot:') || by.startsWith('review:'))

/** Mục bỏ do bot hay tự nhớ ghi thì xoá; do người dặn (hoặc không rõ người ghi) thì chỉ đề xuất "Cần xem". */
export function splitDrops(op: SweepOp, items: MemoryItem[]): { remove: string[]; suggest: string[] } {
  const byId = new Map(items.map((i) => [i.id, i]))
  return { remove: op.bo.filter((id) => botWritten(byId.get(id)?.by)), suggest: op.bo.filter((id) => !botWritten(byId.get(id)?.by)) }
}
