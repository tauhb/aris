import type { ApiAuth, ApiOperation, ApiSpec } from '@aris/db'

export const SPEC_MAX_BYTES = 2 * 1024 * 1024
export const OP_LIMIT = 200
export const DESC_MAX = 500
export interface Skipped { name: string; reason: string }
export interface TagCount { name: string; count: number }
export type ParseResult =
  | { kind: 'ok'; title: string; spec: ApiSpec; skipped: Skipped[]; tags: TagCount[] }
  | { kind: 'error'; errors: string[] }
  | { kind: 'too_many'; total: number; tags: TagCount[] }

export const cutText = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** Mã thao tác snake_case ascii (bỏ dấu, tách camelCase), tối đa 60 ký tự; không bắt đầu bằng số. Không có '@' hay khoảng trắng (usableOpName của runtime). */
export function snakeId(s: string): string {
  const base = s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60).replace(/_+$/, '')
  if (!base) return 'operation'
  return /^[0-9]/.test(base) ? `op_${base}`.slice(0, 60) : base
}

export function uniqueIds(): (base: string) => string {
  const used = new Set<string>()
  return (base) => { let id = base; for (let i = 2; used.has(id); i++) id = `${base}_${i}`; used.add(id); return id }
}

function tagCounts(ops: ApiOperation[]): TagCount[] {
  const m = new Map<string, number>()
  for (const o of ops) for (const t of o.tags ?? []) m.set(t, (m.get(t) ?? 0) + 1)
  return [...m].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name))
}

/** Lọc theo nhóm tags (nếu chọn), áp trần 200 thao tác. */
export function finishParse(p: { title: string; baseUrl: string; auth: ApiAuth; ops: ApiOperation[]; skipped: Skipped[]; tags?: string[] }): ParseResult {
  const all = tagCounts(p.ops)
  const ops = p.tags?.length ? p.ops.filter((o) => o.tags?.some((t) => p.tags!.includes(t))) : p.ops
  if (ops.length > OP_LIMIT) return { kind: 'too_many', total: ops.length, tags: all }
  const spec: ApiSpec = { baseUrl: p.baseUrl, auth: p.auth, operations: ops, ...(p.tags?.length ? { tagFilter: [...p.tags].sort() } : {}) }
  return { kind: 'ok', title: p.title, spec, skipped: p.skipped, tags: all }
}
