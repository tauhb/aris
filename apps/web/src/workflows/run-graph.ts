// Suy từ các bước đã chạy: bước gần nhất của mỗi mã bước và các cạnh đã đi (thuần, không phụ thuộc canvas).
import { regionsOf, virtualEdgesOf, type Edge, type Graph, type Step } from '@aris/contracts/workflows'
import { portsFor } from './graph-state.ts'

/** Lần chạy gần nhất theo (seq, attempt) của mỗi mã bước. */
export function latestByStep<T extends { stepId: string; seq: number; attempt: number }>(steps: T[]): Map<string, T> {
  const m = new Map<string, T>()
  for (const s of steps) {
    const cur = m.get(s.stepId)
    if (!cur || s.seq > cur.seq || (s.seq === cur.seq && s.attempt > cur.attempt)) m.set(s.stepId, s)
  }
  return m
}

/**
 * Cạnh đã đi: bước nguồn đã ra đúng cổng đó (ở lần thử nào cũng tính) và bước đích có chạy. Khoá "từ:cổng".
 * Gồm cả đường ảo của nhánh (cổng hở trong nhánh đi thẳng tới Gộp). Song song ra cổng nội bộ `__join` sau khi mọi nhánh xong,
 * nên cạnh Song song → nhánh tính là đã đi khi Song song có chạy và bước đầu nhánh (gom từ lần chạy nhánh) có chạy.
 */
export function walkedEdges(graph: Graph, steps: Array<{ stepId: string; seq: number; attempt: number; port: string | null }>): Set<string> {
  const latest = latestByStep(steps)
  const ports = new Set(steps.filter((s) => s.port).map((s) => `${s.stepId}\u0000${s.port}`))
  const parallel = new Set(graph.steps.filter((s) => s.kind === 'flow.parallel').map((s) => s.id))
  const walked = (e: Edge) => latest.has(e.to) && (ports.has(`${e.from}\u0000${e.port}`) || (parallel.has(e.from) && e.port !== 'error' && latest.has(e.from)))
  return new Set(runEdges(graph).filter(walked).map((e) => `${e.from}:${e.port}`))
}

/** Cạnh vẽ trên canvas lần chạy: cạnh thật, cộng đường ảo (cổng hở trong nhánh Song song tới Gộp) đánh dấu `virtual`. */
export function runEdges(graph: Graph): Array<Edge & { virtual?: true }> {
  const real = new Set(graph.edges.map((e) => `${e.from}\u0000${e.port}`))
  let extra: Edge[] = []
  try { extra = virtualEdgesOf(graph).filter((e) => !real.has(`${e.from}\u0000${e.port}`)) } catch { extra = [] }
  return [...graph.edges, ...extra.map((e) => ({ ...e, virtual: true as const }))]
}

/** Song song và nhánh chứa một bước (bước không nằm trong nhánh nào: null). */
export function branchOf(graph: Graph, stepId: string): { parallelId: string; key: string; index: number } | null {
  for (const r of regionsOf(graph).regions) {
    const i = r.branches.findIndex((b) => b.steps.has(stepId))
    if (i >= 0) return { parallelId: r.parallelId, key: r.branches[i]!.key, index: i }
  }
  return null
}

/** Tên nhánh thứ `index` của bước Song song (thứ tự lần chạy nhánh = thứ tự nhánh trong vùng). */
export function branchName(graph: Graph, parallelId: string, index: number): string {
  const r = regionsOf(graph).regions.find((x) => x.parallelId === parallelId)
  const key = r?.branches[index]?.key
  const p = graph.steps.find((s) => s.id === parallelId)
  const list = (p?.config as { branches?: Array<{ key?: unknown; name?: unknown }> } | null)?.branches ?? []
  const b = list.find((x) => x?.key === key) ?? list[index]
  return typeof b?.name === 'string' && b.name ? b.name : typeof b?.key === 'string' ? b.key : `Nhánh ${index + 1}`
}

/** Kiểu cạnh trên canvas lần chạy: đã đi tô đậm màu nhấn, không đi làm mờ. */
export const EDGE_WALKED = { strokeWidth: 2.5, stroke: 'var(--accent)' } as const
export const EDGE_IDLE = { opacity: 0.35 } as const

/** Cổng nội bộ của Song song khi mọi nhánh xong (runtime JOIN_PORT): không có trên đồ nên không lộ mã ra người xem. */
export const JOIN_PORT = '__join'
/** Nhãn hiện của một cổng đã đi (lịch sử lần chạy): nhãn trên thẻ, cổng nội bộ `__join` thành "Các nhánh đã xong". */
export function portLabel(step: Pick<Step, 'kind' | 'config'>, port: string): string {
  if (port === JOIN_PORT) return 'Các nhánh đã xong'
  return portsFor(step).find((p) => p.key === port)?.label ?? port
}
