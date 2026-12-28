// Bản sửa được giữ trong sessionStorage khi chưa lưu được (STALE, rời trang lúc còn bẩn, lỗi mạng).
// Là một danh sách (mới nhất trước, tối đa KEPT_MAX bản) nên bản mới không ghi đè bản cũ; chỉ Khôi phục, Bỏ, hoặc
// (với bản "rời trang") lưu thành công mới xoá. Mọi truy cập bọc try/catch vì sessionStorage có thể bị chặn.
import type { Graph } from '@aris/contracts/workflows'

export interface KeptEntry { id: string; at: number; graph: Graph }
export const KEPT_MAX = 5
const PREFIX = 'wf-draft-'
/** Khoá theo người: hai người dùng chung trình duyệt không thấy bản sửa của nhau. */
const key = (uid: string, wfId: string) => `${PREFIX}${uid}-${wfId}`
const isGraph = (g: unknown): g is Graph => !!g && typeof g === 'object' && Array.isArray((g as Graph).steps) && Array.isArray((g as Graph).edges)

export const newKeptId = (kind: 'stale' | 'leave') => `${kind}-${Math.random().toString(36).slice(2, 10)}`

export function listKept(uid: string, wfId: string): KeptEntry[] {
  try {
    const raw = sessionStorage.getItem(key(uid, wfId))
    const v = raw ? JSON.parse(raw) : null
    if (Array.isArray(v)) return v.filter((e): e is KeptEntry => !!e && typeof e.id === 'string' && isGraph(e.graph)).slice(0, KEPT_MAX)
    if (isGraph(v)) return [{ id: 'legacy', at: 0, graph: v }] // định dạng cũ: một đồ
  } catch { /* hỏng hoặc bị chặn: coi như không có */ }
  return []
}

const save = (uid: string, wfId: string, list: KeptEntry[]) => {
  try { if (list.length) sessionStorage.setItem(key(uid, wfId), JSON.stringify(list.slice(0, KEPT_MAX))); else sessionStorage.removeItem(key(uid, wfId)) } catch { /* bỏ qua */ }
}

/** Ghi (hoặc cập nhật tại chỗ) một bản; bản mới nhất lên đầu. Quá giới hạn thì bỏ bản cũ nhất. */
export function upsertKept(uid: string, wfId: string, entryId: string, graph: Graph): void {
  const rest = listKept(uid, wfId).filter((e) => e.id !== entryId)
  save(uid, wfId, [{ id: entryId, at: Date.now(), graph }, ...rest])
}

export function removeKept(uid: string, wfId: string, entryId: string): void {
  save(uid, wfId, listKept(uid, wfId).filter((e) => e.id !== entryId))
}

/** Xoá bản giữ của mọi người khác `keepUid` (và khoá cũ không có mã người). Không có `keepUid` thì xoá hết (đăng xuất). */
export function clearKept(keepUid?: string): void {
  try {
    const own = keepUid ? `${PREFIX}${keepUid}-` : null
    for (const k of Object.keys(sessionStorage)) if (k.startsWith(PREFIX) && !(own && k.startsWith(own))) sessionStorage.removeItem(k)
  } catch { /* bị chặn: bỏ qua */ }
}
