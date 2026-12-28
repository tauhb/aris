import { safeGet, safeSet } from './storage.ts'

/** Gần đây của bảng ⌘K (GĐ 7 P2): tối đa 5 chỗ đã mở, mới nhất đầu, chỉ id (tên lấy từ dữ liệu lúc hiện). Lưu `aris.recent` như `aris.theme`. */
export type RecentKind = 'bot' | 'group' | 'guest' | 'routine' | 'memory'
export type Recent = { kind: RecentKind; id: string; scope?: 'space' | 'bot' }
const KEY = 'aris.recent'
const MAX = 5
const KINDS = new Set<RecentKind>(['bot', 'group', 'guest', 'routine', 'memory'])
const valid = (x: unknown): x is Recent => !!x && typeof x === 'object' && KINDS.has((x as Recent).kind) && typeof (x as Recent).id === 'string'
  && ((x as Recent).scope === undefined || (x as Recent).scope === 'space' || (x as Recent).scope === 'bot')
const same = (a: Recent, b: Recent) => a.kind === b.kind && a.id === b.id && (a.scope ?? null) === (b.scope ?? null)
const clean = (r: Recent): Recent => (r.scope ? { kind: r.kind, id: r.id, scope: r.scope } : { kind: r.kind, id: r.id })

export function readRecent(): Recent[] {
  try { const v: unknown = JSON.parse(safeGet(KEY) ?? '[]'); return Array.isArray(v) ? v.filter(valid).map(clean).slice(0, MAX) : [] } catch { return [] }
}
const write = (list: Recent[]) => safeSet(KEY, JSON.stringify(list.slice(0, MAX)))
export function pushRecent(r: Recent) { write([clean(r), ...readRecent().filter((x) => !same(x, r))]) }
export function dropRecent(gone: Recent[]) { if (gone.length) write(readRecent().filter((x) => !gone.some((g) => same(g, x)))) }
