// Canvas chỉ đọc của một lần chạy (spec 9.4): đồ của lần chạy, bước đã đi có viên trạng thái, cạnh đã đi tô đậm, phần không đi làm mờ.
// NC25: khung nhánh của Song song, đường ảo nhánh → Gộp (nét đứt), bước trong nhánh lấy trạng thái từ lần chạy nhánh (RunDetail gom vào `steps`).
// Nạp lười cùng chunk với canvas sửa đồ: @xyflow/react không vào chunk chính.
import { useCallback, useEffect, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Background, Controls, MarkerType, ReactFlow, ReactFlowProvider, useReactFlow, useStore, type Edge as FlowEdge } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type { Graph } from '@aris/contracts/workflows'
import { useRpc } from '../lib/rpc.ts'
import { useColorMode } from './color-mode.ts'
import { stepStatusLabel } from './format.ts'
import { BranchLayer } from './BranchLayer.tsx'
import { EDGE_IDLE, EDGE_WALKED, latestByStep, runEdges, walkedEdges } from './run-graph.ts'
import { portsFor, summaryOf } from './graph-state.ts'
import { StepCtx, StepNode, type StepFlowNode } from './StepNode.tsx'

const nodeTypes = { step: StepNode }
const FIT = { maxZoom: 1, padding: 0.15 }
// Bấm node đi qua onNodeClick của canvas (xyflow cũng bật pointer-events cho node nhờ nó); ctx.select để trống nên không gọi hai lần.
const CTX = { select() {}, readOnly: true, openAdd() {} }

export interface RunCanvasStep { stepId: string; seq: number; attempt: number; status: string; port: string | null }

function Inner({ graph, steps, spaceId, selected, onSelect }: { graph: Graph; steps: RunCanvasStep[]; spaceId: string; selected: string | null; onSelect(id: string): void }) {
  const rpc = useRpc()
  const colorMode = useColorMode()
  // Khung đổi cỡ (xoay máy, thu cửa sổ) thì vẽ lại vừa khung: fitView chỉ chạy một lần lúc nạp nên đồ có thể nằm ngoài khung nhỏ.
  const flow = useReactFlow()
  const w = useStore((s) => s.width)
  const h = useStore((s) => s.height)
  useEffect(() => { if (w > 0 && h > 0) void flow.fitView(FIT) }, [w, h, flow])
  const bots = useQuery({ queryKey: ['bots', spaceId], queryFn: () => rpc.bots.list({ spaceId }) })
  const tables = useQuery({ queryKey: ['tables', spaceId], queryFn: () => rpc.tables.list({ spaceId }) })
  // Bước Gọi/Lặp: tên workflow con (cùng khoá với danh sách workflow) thay cho "workflow con".
  const hasChild = useMemo(() => graph.steps.some((s) => s.kind === 'flow.call' || s.kind === 'flow.each'), [graph.steps])
  const wfs = useQuery({ queryKey: ['workflows', spaceId], queryFn: () => rpc.workflows.list({ spaceId }), enabled: hasChild, staleTime: 15_000 })
  const ctx = useMemo(() => ({
    bots: new Map((bots.data ?? []).map((b) => [b.id, b.name] as const)),
    tables: new Map((tables.data ?? []).map((t) => [t.id, t.name] as const)),
    ...(wfs.data ? { workflows: new Map(wfs.data.map((w) => [w.id, w.name] as const)) } : {}),
  }), [bots.data, tables.data, wfs.data])
  const latest = useMemo(() => latestByStep(steps), [steps])
  const walked = useMemo(() => walkedEdges(graph, steps), [graph, steps])
  const nodes: StepFlowNode[] = useMemo(() => graph.steps.map((s) => {
    const sr = latest.get(s.id)
    const st = sr ? stepStatusLabel(sr.status) : null
    const run = sr && st ? { label: st.label, tone: st.tone, state: sr.status === 'failed' ? ('err' as const) : ('ok' as const) } : { label: '', tone: '' as const, state: 'idle' as const }
    const ports = portsFor(s).map((p) => ({ ...p, connected: true }))
    return {
      id: s.id, type: 'step', position: s.pos, selected: selected === s.id, focusable: false, draggable: false, initialWidth: 220, initialHeight: 120,
      data: { step: s, summary: summaryOf(s, ctx), warn: false, selected: selected === s.id, ports, run },
    }
  }), [graph.steps, latest, ctx, selected])
  const edges: FlowEdge[] = useMemo(() => runEdges(graph).map((e) => {
    const on = walked.has(`${e.from}:${e.port}`)
    return {
      id: `${e.virtual ? 'v:' : ''}${e.from}:${e.port}`, source: e.from, sourceHandle: e.port, target: e.to, type: 'smoothstep',
      className: `${on ? 'walked' : 'idle'}${e.virtual ? ' wf-edge-virtual' : ''}`,
      style: on ? EDGE_WALKED : EDGE_IDLE,
      markerEnd: { type: MarkerType.ArrowClosed, color: on ? 'var(--accent)' : 'var(--faint)' }, selectable: false, focusable: false,
    }
  }), [graph, walked])
  // Khung nhánh: vị trí cố định theo đồ, kích thước đo được của thẻ (chưa đo: 220×120 như lúc dựng).
  const sizes = useStore((s) => Array.from(s.nodeLookup.values()).map((n) => `${n.id}:${n.measured?.width ?? 0}:${n.measured?.height ?? 0}`).join('|'))
  const measured = useMemo(() => new Map(sizes.split('|').filter(Boolean).map((x) => { const [id, w2, h2] = x.split(':'); return [id!, { width: Number(w2) || 220, height: Number(h2) || 120 }] as const })), [sizes])
  const posOf = useCallback((id: string) => graph.steps.find((x) => x.id === id)?.pos ?? { x: 0, y: 0 }, [graph.steps])
  const sizeOf = useCallback((id: string) => measured.get(id) ?? { width: 220, height: 120 }, [measured])
  return (
    <StepCtx.Provider value={CTX}>
      <ReactFlow<StepFlowNode>
        id="run" onNodeClick={(_, n) => onSelect(n.id)}
        nodes={nodes} edges={edges} nodeTypes={nodeTypes} colorMode={colorMode}
        nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} panOnDrag deleteKeyCode={null}
        fitView fitViewOptions={FIT} minZoom={0.2} maxZoom={1.5} proOptions={{ hideAttribution: true }}
      >
        <Background />
        <Controls showInteractive={false} />
        <BranchLayer graph={graph} posOf={posOf} sizeOf={sizeOf} readOnly onPick={() => {}} />
      </ReactFlow>
    </StepCtx.Provider>
  )
}

export default function RunCanvas(props: { graph: Graph; steps: RunCanvasStep[]; spaceId: string; selected: string | null; onSelect(id: string): void }) {
  return <ReactFlowProvider><Inner {...props} /></ReactFlowProvider>
}
