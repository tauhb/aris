// Tab "Phiên bản" trong hộp Xuất bản: danh sách, "Xem" mở canvas chỉ đọc, "Chép sang nháp" (hỏi xác nhận vì ghi đè nháp).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Background, Controls, MarkerType, ReactFlow, ReactFlowProvider, type Edge as FlowEdge } from '@xyflow/react'
import { useQuery } from '@tanstack/react-query'
import { graphIdsToNames, type Graph } from '@aris/contracts/workflows'
import { useRpc } from '../lib/rpc.ts'
import { useColorMode } from './color-mode.ts'
import { portsFor, summaryOf, type SummaryCtx } from './graph-state.ts'
import { fmtRel } from './format.ts'
import { StepCtx, StepNode, type StepFlowNode } from './StepNode.tsx'

export interface RestoreInput { id: string; version: number; /** Đồ của phiên bản (dạng mã), dùng khi không tải lại được bản nháp. */ graph: Graph }
const nodeTypes = { step: StepNode }
const READ_ONLY_CTX = { readOnly: true, static: true, select() {}, openAdd() {} }
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)
const isStale = (e: unknown): boolean => (e as { data?: { code?: string } } | null)?.data?.code === 'STALE'

/** Canvas chỉ đọc: không kéo, không nối, không chọn, không có nút "+"; không đụng bản nháp của Editor. */
function VersionCanvas({ graph, ctx: base, spaceId }: { graph: Graph; ctx: SummaryCtx; spaceId?: string | undefined }) {
  const colorMode = useColorMode()
  const rpc = useRpc()
  // Bước Gọi/Lặp hiện tên workflow con. Phiên bản con đang ghim của bản nháp không phải của bản đang xem nên bỏ.
  const hasChild = useMemo(() => graph.steps.some((s) => s.kind === 'flow.call' || s.kind === 'flow.each'), [graph.steps])
  const wfs = useQuery({ queryKey: ['workflows', spaceId], queryFn: () => rpc.workflows.list({ spaceId: spaceId! }), enabled: hasChild && !base.workflows && !!spaceId, staleTime: 15_000 })
  const ctx = useMemo<SummaryCtx>(() => {
    const { pinned: _drop, ...rest } = base
    return !rest.workflows && wfs.data ? { ...rest, workflows: new Map(wfs.data.map((w) => [w.id, w.name] as const)) } : rest
  }, [base, wfs.data])
  const nodes = useMemo<StepFlowNode[]>(() => graph.steps.map((s) => ({
    id: s.id, type: 'step', position: s.pos, selectable: false, draggable: false, connectable: false, focusable: false, initialWidth: 220, initialHeight: 120,
    data: { step: s, summary: summaryOf(s, ctx), warn: false, selected: false, ports: portsFor(s).map((p) => ({ ...p, connected: true })) },
  })), [graph, ctx])
  const edges = useMemo<FlowEdge[]>(() => graph.edges.map((e) => ({
    id: `${e.from}:${e.port}`, source: e.from, sourceHandle: e.port, target: e.to, type: 'smoothstep', selectable: false, focusable: false, markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--faint)' },
  })), [graph])
  return (
    <div className="wf-vcanvas" role="region" aria-label="Canvas phiên bản (chỉ đọc)">
      <StepCtx.Provider value={READ_ONLY_CTX}>
        <ReactFlowProvider>
          <ReactFlow<StepFlowNode> nodes={nodes} edges={edges} nodeTypes={nodeTypes} colorMode={colorMode} fitView fitViewOptions={{ maxZoom: 1, padding: 0.15 }} minZoom={0.2} maxZoom={1.5} proOptions={{ hideAttribution: true }}
            nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} deleteKeyCode={null}>
            <Background />
            <Controls showInteractive={false} />
          </ReactFlow>
        </ReactFlowProvider>
      </StepCtx.Provider>
    </div>
  )
}

export function VersionsPanel({ workflowId, spaceId, ctx, onRestore, canRestore, onBusy, onClose }: { workflowId: string; spaceId?: string | undefined; ctx: SummaryCtx; onRestore(v: RestoreInput): Promise<void>; canRestore: boolean; onBusy(b: boolean): void; onClose(): void }) {
  const rpc = useRpc()
  const [viewing, setViewing] = useState<{ id: string; version: number } | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  // Vào chế độ xem hay hỏi xác nhận thì đưa focus vào chỗ mới (nút vừa bấm đã biến mất); xác nhận ghi đè thì focus Huỷ.
  useEffect(() => { if (viewing) backRef.current?.focus() }, [viewing])
  useEffect(() => { if (confirm) cancelRef.current?.focus() }, [confirm])
  const list = useQuery({ queryKey: ['workflow-versions', workflowId], queryFn: () => rpc.workflows.versions.list({ id: workflowId }), retry: false })
  const one = useQuery({ queryKey: ['workflow-version', viewing?.id], queryFn: () => rpc.workflows.versions.get({ versionId: viewing!.id }), enabled: !!viewing, retry: false, staleTime: 60_000 })
  const names = useMemo(() => (one.data ? graphIdsToNames(one.data.graph) : null), [one.data])

  const back = () => {
    const vid = viewing?.id
    setViewing(null); setConfirm(false); setErr(null)
    requestAnimationFrame(() => document.getElementById(`wf-vview-${vid}`)?.focus())
  }
  const restore = async () => {
    if (!viewing || !one.data || busy) return
    setBusy(true); onBusy(true); setErr(null)
    try { await onRestore({ id: viewing.id, version: viewing.version, graph: one.data.graph }) }
    catch (e) {
      setConfirm(false)
      setErr(isStale(e) ? 'Có người vừa sửa workflow này nên chưa chép được. Đóng hộp, bấm "Tải bản mới" rồi thử lại.' : errText(e, 'Không chép được sang bản nháp.'))
    } finally { setBusy(false); onBusy(false) }
  }

  if (viewing) {
    return (
      <>
        <div className="wf-vhead">
          <button ref={backRef} type="button" className="btn-text" disabled={busy} onClick={back}>Quay lại danh sách</button>
          <strong>{`Phiên bản ${viewing.version} (chỉ đọc)`}</strong>
        </div>
        {one.isPending && <p className="sp-body" role="status">Đang tải phiên bản…</p>}
        {one.error != null && <p className="form-error" role="alert">{errText(one.error, 'Không tải được phiên bản này.')}</p>}
        {names && <VersionCanvas graph={names} ctx={ctx} spaceId={spaceId} />}
        {err && <p className="form-error" role="alert">{err}</p>}
        {confirm ? (
          <div className="wf-confirm" role="group" aria-label="Xác nhận ghi đè bản nháp">
            <p className="sp-body">{`Chép phiên bản ${viewing.version} sang bản nháp sẽ thay toàn bộ bản nháp hiện tại, kể cả các thay đổi chưa xuất bản. Tiếp tục?`}</p>
            <div className="ng-foot">
              <button ref={cancelRef} type="button" className="btn-text" disabled={busy} onClick={() => { setConfirm(false); requestAnimationFrame(() => document.getElementById('wf-vcopy')?.focus()) }}>Huỷ</button>
              <button type="button" className="btn-primary" disabled={busy} onClick={() => void restore()}>{busy ? 'Đang chép…' : 'Ghi đè bản nháp'}</button>
            </div>
          </div>
        ) : (
          <div className="ng-foot">
            <button type="button" className="btn-text" onClick={onClose}>Đóng</button>
            {canRestore ? <button id="wf-vcopy" type="button" className="btn-primary" disabled={!one.data} onClick={() => { setErr(null); setConfirm(true) }}>Chép sang nháp</button> : <span className="wf-hint">Chép sang nháp chỉ làm được trên máy tính.</span>}
          </div>
        )}
      </>
    )
  }
  return (
    <>
      {list.isPending && <p className="sp-body" role="status">Đang tải các phiên bản…</p>}
      {list.error != null && <p className="form-error" role="alert">{errText(list.error, 'Không tải được danh sách phiên bản.')}</p>}
      {list.data && list.data.length === 0 && <p className="sp-body">Chưa có phiên bản nào. Xuất bản để tạo phiên bản đầu tiên.</p>}
      {list.data && list.data.length > 0 && (
        <ul className="wf-vlist" aria-label="Các phiên bản">
          {list.data.map((v) => (
            <li key={v.id} className="wf-vitem">
              <div className="wf-vtxt">
                <strong>{`Phiên bản ${v.version}`}</strong>
                <span className="wf-hint">{`${v.publishedBy.name} · ${fmtRel(new Date(v.createdAt))}`}</span>
                {v.note && <span className="wf-vnote">{v.note}</span>}
              </div>
              <button id={`wf-vview-${v.id}`} type="button" className="btn-text" aria-label={`Xem phiên bản ${v.version}`} disabled={busy} onClick={() => { setViewing({ id: v.id, version: v.version }); setErr(null) }}>Xem</button>
            </li>
          ))}
        </ul>
      )}
      <div className="ng-foot"><button type="button" className="btn-text" onClick={onClose}>Đóng</button></div>
    </>
  )
}
