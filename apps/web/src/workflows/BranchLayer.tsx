// Khung nhánh của Song song trên canvas: nền nhạt, viền đứt, nhãn "Nhánh: <tên>" bao các bước của mỗi nhánh (bản vẽ NC25 màn 1).
// Vẽ trong lớp viewport của canvas (cùng toạ độ với thẻ bước) và nằm dưới thẻ; vị trí tính từ vị trí đang kéo nên khung bám bước khi kéo.
import { useMemo } from 'react'
import { EdgeLabelRenderer, ViewportPortal } from '@xyflow/react'
import { regionsOf, virtualEdgesOf, type Edge, type Graph } from '@aris/contracts/workflows'

type Pos = { x: number; y: number }
type Size = { width: number; height: number }
export interface BranchFrame { key: string; parallelId: string; parallelName: string; label: string; x: number; y: number; w: number; h: number
  /** Nhãn nằm phía xa bước Song song (`start` trái, `end` phải): đường từ cổng Song song tới bước đầu nhánh đi ngang dải trên của khung từ phía Song song, nên nhãn không che nó và không sát chấm cổng Lỗi. */ side: 'start' | 'end' }

/** Lề trong của khung quanh các bước và chỗ cho nhãn ở mép trên. */
const PAD = 16
const LABEL = 24
/** Lề dưới: đủ bao nút "+" treo dưới cổng của thẻ cuối nhánh. */
const BOTTOM = 32

/** Đường ảo của đồ (vẽ nét đứt): cổng chưa nối trong nhánh Song song đi thẳng tới Gộp, nhánh rỗng chưa nối cũng vậy. */
export function openBranchEdges(graph: Graph): Edge[] {
  const real = new Set(graph.edges.map((e) => `${e.from}\u0000${e.port}`))
  return virtualEdgesOf(graph).filter((e) => !real.has(`${e.from}\u0000${e.port}`))
}

/** Khung của từng nhánh có bước (nhánh rỗng không có khung). `posOf`: vị trí hiện của bước (vị trí đang kéo nếu có), `sizeOf`: kích thước đã đo. */
export function branchFrames(graph: Graph, posOf: (id: string) => Pos, sizeOf: (id: string) => Size): BranchFrame[] {
  const byId = new Map(graph.steps.map((s) => [s.id, s]))
  const out: BranchFrame[] = []
  for (const r of regionsOf(graph).regions) {
    const p = byId.get(r.parallelId)
    const parCenter = p ? posOf(p.id).x + sizeOf(p.id).width / 2 : 0
    const names = new Map(((p?.config as { branches?: Array<{ key?: unknown; name?: unknown }> } | null)?.branches ?? []).flatMap((b) => (typeof b?.key === 'string' ? [[b.key, typeof b.name === 'string' && b.name ? b.name : b.key] as const] : [])))
    for (const b of r.branches) {
      if (b.steps.size === 0) continue
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (const id of b.steps) {
        const at = posOf(id)
        const sz = sizeOf(id)
        minX = Math.min(minX, at.x); minY = Math.min(minY, at.y)
        maxX = Math.max(maxX, at.x + sz.width); maxY = Math.max(maxY, at.y + sz.height)
      }
      out.push({ key: `${r.parallelId}:${b.key}`, parallelId: r.parallelId, parallelName: p?.name ?? '', label: `Nhánh: ${names.get(b.key) ?? b.key}`, x: minX - PAD, y: minY - PAD - LABEL, w: maxX - minX + 2 * PAD, h: maxY - minY + PAD + BOTTOM + LABEL, side: (minX + maxX) / 2 < parCenter ? 'start' : 'end' })
    }
  }
  return out
}

export function BranchLayer({ graph, posOf, sizeOf, readOnly, onPick }: { graph: Graph; posOf(id: string): Pos; sizeOf(id: string): Size; readOnly: boolean; /** Bấm nhãn: mở bước Song song (đổi tên nhánh). */ onPick(parallelId: string): void }) {
  const frames = useMemo(() => branchFrames(graph, posOf, sizeOf), [graph, posOf, sizeOf])
  if (frames.length === 0) return null
  // Khung ở lớp dưới đường nối; nhãn ở lớp nhãn cạnh (trên đường nối, dưới thẻ) với nền đặc,
  // để đường từ cổng Song song chạy ngang qua dải trên của khung không đè lên chữ.
  return (
    <>
      <ViewportPortal>
        {frames.map((f) => (
          <div key={f.key} className="wf-br" data-br={f.key} style={{ transform: `translate(${f.x}px, ${f.y}px)`, width: f.w, height: f.h }} />
        ))}
      </ViewportPortal>
      <EdgeLabelRenderer>
        {frames.map((f) => (
          <div key={f.key} className={`wf-br-label${f.side === 'end' ? ' wf-br-end' : ''}`} style={{ transform: `translate(${f.x}px, ${f.y}px)`, width: f.w }}>
            {readOnly
              ? <span className="wf-br-tag" title={f.label}>{f.label}</span>
              : <button type="button" className="wf-br-tag nodrag nopan" title={`Mở bước Song song '${f.parallelName}' để đổi tên nhánh`} onClick={() => onPick(f.parallelId)}>{f.label}</button>}
          </div>
        ))}
      </EdgeLabelRenderer>
    </>
  )
}
