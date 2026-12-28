// Xếp vị trí các bước bằng dagre (cha ở trên, con ở dưới, cùng một cột/hàng thì cách đều). Dùng chung web (nút "Sắp gọn") và bot dựng workflow (NC24).
import dagre from '@dagrejs/dagre'
import type { Graph } from './workflows.ts'

export const NODE_W = 220
export const NODE_H = 120
export interface Pos { x: number; y: number }

/** Vị trí góc trên trái mới của từng bước. Đồ rỗng trả {}. */
export function autoLayout(graph: Graph): Record<string, Pos> {
  if (graph.steps.length === 0) return {}
  const g = new dagre.graphlib.Graph()
  g.setGraph({ rankdir: 'TB', nodesep: 56, ranksep: 70, marginx: 0, marginy: 0 })
  g.setDefaultEdgeLabel(() => ({}))
  for (const s of graph.steps) g.setNode(s.id, { width: NODE_W, height: NODE_H })
  for (const e of graph.edges) if (g.hasNode(e.from) && g.hasNode(e.to)) g.setEdge(e.from, e.to)
  dagre.layout(g)
  const out: Record<string, Pos> = {}
  for (const s of graph.steps) {
    const n = g.node(s.id)
    out[s.id] = { x: Math.round(n.x - NODE_W / 2), y: Math.round(n.y - NODE_H / 2) }
  }
  return out
}
