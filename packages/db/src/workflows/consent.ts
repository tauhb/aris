// NC24/NC25: đồng ý cho quy trình tự làm thao tác ghi qua kết nối. Mục đồng ý là (khoá, chữ ký): khoá băm (connectorId, via, op), chữ ký băm thêm toàn bộ tham số của bước.
// Cả hai tính lại từ đồ mỗi lần, không tin cột lưu một mình.
import { createHash } from 'node:crypto'
import { sideEffectOf, type Graph, type Step } from '@aris/contracts/workflows'

/** `sig` null: đồng ý dạng cũ (chỉ theo khoá), chỉ còn hiệu lực ở đúng phiên bản `Consent.versionId`. */
export interface ConsentItem { key: string; sig: string | null }
export interface Consent { userId: string; items: ConsentItem[]; /** Phiên bản mà đồng ý dạng cũ còn hiệu lực (migration 0096 điền bản hiện hành lúc nâng cấp). */ versionId?: string | null }
export interface WriteOf { stepId: string; stepName: string; connectorId: string; op: string; via: { kind: 'mine' } | { kind: 'shared'; connectionId: string }; key: string; /** Băm khoá + toàn bộ tham số của bước. */ sig: string }

/** Chuẩn hoá để băm: khoá sắp xếp, bỏ khoá `undefined` (khoá giống số nguyên do JS xếp lên đầu theo số). Dùng chung với approval-binding. */
export const canonOf = (v: unknown): unknown => Array.isArray(v) ? v.map(canonOf)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, canonOf(x)]))
  : v

/** Chuỗi JSON ổn định của `canonOf`. */
export const stableJson = (v: unknown): string => JSON.stringify(canonOf(v)) ?? 'null'

/** SHA-256 của JSON chuẩn hoá (khoá sắp xếp) của connectorId, via, op. */
export function writeKeyOf(c: { connectorId: string; via: unknown; op: string }): string {
  const v = c.via as { kind?: string; connectionId?: string } | null
  const via = v?.kind === 'shared' ? { connectionId: String(v.connectionId ?? ''), kind: 'shared' } : { kind: 'mine' }
  return createHash('sha256').update(JSON.stringify({ connectorId: c.connectorId, op: c.op, via })).digest('hex')
}

/** Chữ ký của một bước ghi: băm khoá + toàn bộ tham số (kể cả phần chuỗi rút gọn đã cắt). Đổi tên bước hay vị trí không đổi chữ ký. */
export function writeSig(key: string, step: Pick<Step, 'config'> | undefined): string {
  const args = (step?.config as { args?: unknown } | null | undefined)?.args ?? {}
  return createHash('sha256').update(key).update('\u0000').update(stableJson(args)).digest('hex')
}

/** Thao tác ghi qua kết nối trong đồ (bước Gọi kết nối không phải đọc). */
export function writesOf(graph: Graph): WriteOf[] {
  const out: WriteOf[] = []
  for (const s of graph.steps) {
    if (s.kind !== 'connector.call' || !sideEffectOf(s)) continue
    const c = (s.config ?? {}) as { connectorId?: unknown; via?: unknown; op?: unknown }
    const connectorId = String(c.connectorId ?? ''), op = String(c.op ?? '')
    const via = (c.via as WriteOf['via'] | undefined)?.kind === 'shared' ? c.via as WriteOf['via'] : { kind: 'mine' as const }
    const key = writeKeyOf({ connectorId, via, op })
    out.push({ stepId: s.id, stepName: s.name, connectorId, op, via, key, sig: writeSig(key, s) })
  }
  return out
}

/** Đọc cả dạng mới `{userId, items}` lẫn dạng cũ `{userId, keys}` (khoá cũ thành mục không chữ ký). */
export function parseConsent(v: unknown): Consent | null {
  const c = v as { userId?: unknown; items?: unknown; keys?: unknown; versionId?: unknown } | null
  if (!c || typeof c !== 'object' || typeof c.userId !== 'string') return null
  let items: ConsentItem[]
  if (Array.isArray(c.items)) {
    items = c.items.flatMap((i): ConsentItem[] => {
      const x = i as { key?: unknown; sig?: unknown } | null
      return x && typeof x.key === 'string' ? [{ key: x.key, sig: typeof x.sig === 'string' ? x.sig : null }] : []
    })
  } else if (Array.isArray(c.keys)) items = c.keys.filter((k): k is string => typeof k === 'string').map((key) => ({ key, sig: null }))
  else return null
  return { userId: c.userId, items, ...(typeof c.versionId === 'string' || c.versionId === null ? { versionId: c.versionId } : {}) }
}

/**
 * Lần chạy được phép làm thao tác ghi này: người đồng ý chính là `run_as`, và có mục cùng khoá mà chữ ký khớp chữ ký của bước,
 * hoặc mục dạng cũ (chữ ký null) khi đồng ý ấy còn hiệu lực ở đúng phiên bản của lần chạy. Thiếu mã phiên bản thì dạng cũ không bao giờ phủ.
 */
export function consentCovers(run: { consent: unknown; runAs: string | null; versionId: string | null }, c: { connectorId: string; via: unknown; op: string }, sig: string): boolean {
  const k = parseConsent(run.consent)
  if (!k || !run.runAs || k.userId !== run.runAs) return false
  const key = writeKeyOf(c)
  return k.items.some((i) => i.key === key && (i.sig === null ? !!run.versionId && k.versionId === run.versionId : i.sig === sig))
}
