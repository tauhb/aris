// NC24: so hai đồ workflow (thẻ duyệt của bot, dải "Xem thay đổi" trên canvas). Theo mã bước; vị trí không tính.
import type { Graph } from './workflows.ts'

/** JSON chuẩn hoá: khoá sắp xếp để thứ tự khoá không làm hai config giống nhau thành khác nhau. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v) ?? 'null'
}
const stepKey = (s: Graph['steps'][number]) => canon({ kind: s.kind, name: s.name, config: s.config, retry: s.retry !== false })
const edgeKey = (e: Graph['edges'][number]) => `${e.from}\u0000${e.port}\u0000${e.to}`

/** Mã bước thêm, bỏ, đổi (tên, loại, cấu hình, thử lại) và số cạnh khác nhau (thêm cộng bỏ). */
export function diffGraphs(a: Graph, b: Graph): { added: string[]; removed: string[]; changed: string[]; edges: number } {
  const before = new Map(a.steps.map((s) => [s.id, stepKey(s)]))
  const after = new Map(b.steps.map((s) => [s.id, stepKey(s)]))
  const ea = new Set(a.edges.map(edgeKey))
  const eb = new Set(b.edges.map(edgeKey))
  let edges = 0
  for (const k of ea) if (!eb.has(k)) edges++
  for (const k of eb) if (!ea.has(k)) edges++
  return {
    added: b.steps.filter((s) => !before.has(s.id)).map((s) => s.id),
    removed: a.steps.filter((s) => !after.has(s.id)).map((s) => s.id),
    changed: b.steps.filter((s) => before.has(s.id) && before.get(s.id) !== after.get(s.id)).map((s) => s.id),
    edges,
  }
}
