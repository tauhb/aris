// Canvas sửa đồ workflow (NC19): bảng chọn bước, canvas @xyflow/react, bảng bên (Task 24), thanh trên có tự lưu, Chạy thử, Xuất bản, công tắc Bật.
// Import ở đây để chunk nạp lười của WorkflowPage chứa @xyflow/react; không import từ main.
import { useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type DragEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  Background, Controls, MarkerType, MiniMap, Panel, ReactFlow, ReactFlowProvider, SelectionMode, useReactFlow, useStore,
  type Edge as FlowEdge, type NodeChange, type OnConnect,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { graphIdsToNames, graphNamesToIds, GraphZ, isTriggerKind, triggerOf, sideEffectOf, validateGraph, WORKFLOW_LIMITS, type Edge, type Graph, type GraphIssue, type Step, type StepKind } from '@aris/contracts/workflows'
import { Icon } from '../components/Icon.tsx'
import { navigate, workflowPath } from '../lib/route.ts'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { useColorMode } from './color-mode.ts'
import { DraftBanner, type DiffMark } from './DraftDiff.tsx'
import { PublishDialog } from './PublishDialog.tsx'
import type { RestoreInput } from './VersionsPanel.tsx'
import { RunTestDialog, triggerInputMode } from './RunTestDialog.tsx'
import { isNetworkErr } from './errors.ts'
import { ConsentDialog, needConsent, staleVersionId, staleWrites, type ConsentGiven, type ConsentWrite } from './ConsentList.tsx'
import { effectNames } from './effects.ts'
import { markTestDataStale } from './test-data-cache.ts'
import { useAuth } from '../lib/auth.ts'
import { KeyDialog } from './KeyDialog.tsx'
import { canConnect, missingConfig, pasteSize, portsFor, reduce, summaryOf, type EditorState } from './graph-state.ts'
import { autoLayout } from './layout.ts'
import { BranchLayer, openBranchEdges } from './BranchLayer.tsx'
import { CATALOG, GROUP_COLOR } from './catalog.ts'
import { DRAG_TYPE, Palette } from './Palette.tsx'
import { StepPanel } from './StepPanel.tsx'
import { TypingCtx } from './typing.ts'
import { StepCtx, StepNode, type StepFlowNode, type StepNodeData } from './StepNode.tsx'
import { clearKept, listKept, newKeptId, removeKept, upsertKept, type KeptEntry } from './kept-drafts.ts'
import { WorkflowMenu } from './WorkflowMenu.tsx'
import { trackSave } from './save-registry.ts'
import { TopSlotCtx } from './top-slot.ts'
import { isStale, useAutosave } from './useAutosave.ts'

type WorkflowDetail = Awaited<ReturnType<Rpc['workflows']['get']>>
const nodeTypes = { step: StepNode }
const FIT = { maxZoom: 1, padding: 0.15 }
const miniColor = (n: { data?: unknown }) => { const step = (n.data as StepNodeData | undefined)?.step; return step ? GROUP_COLOR[CATALOG[step.kind].group] : 'var(--faint)' }
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)
const issuesOf = (e: unknown): GraphIssue[] => {
  const v = (e as { data?: { issues?: unknown } } | null)?.data?.issues
  return Array.isArray(v) ? (v as GraphIssue[]) : []
}
const isEditable = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')

interface Clip { steps: Step[]; edges: Edge[] }
const CLIP_MARK = 'aris-workflow-steps'
/** GraphZ cho tối đa 200 đường nối. */
const MAX_EDGES = 200

/** Dưới 768px canvas chỉ đọc (spec 9.6). */
function useNarrow(): boolean {
  const q = '(max-width: 767px)'
  const [n, setN] = useState(() => window.matchMedia?.(q).matches ?? false)
  useEffect(() => {
    const m = window.matchMedia?.(q)
    if (!m) return
    const on = () => setN(m.matches)
    on()
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return n
}

function EditorInner({ workflow, active, uid }: { workflow: WorkflowDetail; active: boolean; uid: string }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const flow = useReactFlow()
  const slot = useContext(TopSlotCtx)
  const colorMode = useColorMode()
  const readOnly = useNarrow()
  // Khung hẹp (chỉ đọc): bề rộng khung đổi (xoay máy, thu cửa sổ) thì vẽ lại vừa khung, vì fitView chỉ chạy lúc nạp nên các bước có thể nằm ngoài khung nhỏ.
  // Khung rộng giữ nguyên góc nhìn người đang sửa (mở bảng bên, đổi cỡ cửa sổ không kéo canvas đi); chỉ vẽ lại một lần lúc rời khung hẹp.
  const cw = useStore((s) => s.width)
  const ch = useStore((s) => s.height)
  // Bề rộng khung lúc còn hẹp: rời khung hẹp thì vẽ lại cho tới khi khung thật sự rộng ra (truy vấn media và đo khung không cùng nhịp).
  const narrowW = useRef<number | null>(null)
  useEffect(() => {
    if (cw <= 0 || ch <= 0) return
    // Khung hẹp: chỉ vẽ lại khi bề RỘNG đổi; chiều cao đổi (thanh địa chỉ điện thoại ẩn/hiện khi cuộn) thì giữ mức phóng người xem vừa chỉnh.
    if (readOnly) {
      if (narrowW.current !== cw) { narrowW.current = cw; void flow.fitView(FIT) }
      return
    }
    if (narrowW.current === null) return
    void flow.fitView(FIT)
    if (cw !== narrowW.current) narrowW.current = null
  }, [readOnly, cw, ch, flow])
  const id = workflow.id
  const [state, dispatch] = useReducer(reduce, workflow, (w): EditorState => ({ graph: graphIdsToNames(w.draft), past: [], future: [], selected: [] }))
  const stateRef = useRef(state)
  stateRef.current = state
  const { graph, selected } = state

  // ---- dữ liệu phụ cho dòng tóm tắt ----
  const bots = useQuery({ queryKey: ['bots', workflow.spaceId], queryFn: () => rpc.bots.list({ spaceId: workflow.spaceId }) })
  const tables = useQuery({ queryKey: ['tables', workflow.spaceId], queryFn: () => rpc.tables.list({ spaceId: workflow.spaceId }) })
  // Bước Gọi/Lặp: tên workflow con (cùng khoá với danh sách workflow) và phiên bản con đang ghim ở bản đã xuất bản.
  const hasChild = useMemo(() => graph.steps.some((s) => s.kind === 'flow.call' || s.kind === 'flow.each'), [graph.steps])
  const wfs = useQuery({ queryKey: ['workflows', workflow.spaceId], queryFn: () => rpc.workflows.list({ spaceId: workflow.spaceId }), enabled: hasChild, staleTime: 15_000 })
  const ups = useQuery({ queryKey: ['workflow-child-updates', id], queryFn: () => rpc.workflows.childUpdates({ id }), enabled: hasChild, staleTime: 30_000, retry: false })
  const ctx = useMemo(() => {
    const names = wfs.data ? new Map(wfs.data.map((w) => [w.id, w.name] as const)) : undefined
    // Phiên bản chỉ đúng khi nháp vẫn gọi đúng workflow con đã ghim.
    const childOf = new Map(graph.steps.map((s) => [s.id, (s.config as { workflowId?: unknown } | null)?.workflowId] as const))
    const pinned = new Map((ups.data ?? []).filter((u) => childOf.get(u.stepId) === u.workflowId).map((u) => [u.stepId, u.pinned] as const))
    return {
      bots: new Map((bots.data ?? []).map((b) => [b.id, b.name] as const)),
      tables: new Map((tables.data ?? []).map((t) => [t.id, t.name] as const)),
      ...(names ? { workflows: names } : {}),
      pinned,
    }
  }, [bots.data, tables.data, wfs.data, ups.data, graph.steps])

  // Bản giữ của người khác dùng chung trình duyệt (hay khoá cũ không có mã người) bị dọn khi mở canvas.
  useEffect(() => { if (uid !== 'anon') clearKept(uid) }, [uid])
  // ---- tự lưu ----
  // Các bản sửa đang được giữ (mới nhất trước); bản trùng bản máy chủ thì bỏ ngay.
  const [keptList, setKeptList] = useState<KeptEntry[]>(() => {
    const server = JSON.stringify(graphIdsToNames(workflow.draft))
    for (const e of listKept(uid, id)) if (JSON.stringify(e.graph) === server) removeKept(uid, id, e.id)
    return listKept(uid, id)
  })
  const kept = keptList[0]?.graph ?? null
  const syncKept = () => setKeptList(listKept(uid, id))
  const staleEntry = useRef<string | null>(null)
  const leaveEntry = useRef(newKeptId('leave'))
  const [stale, setStale] = useState(false)
  const staleOn = useRef(false)
  staleOn.current = stale
  const [reloading, setReloading] = useState(false)
  const [reloadErr, setReloadErr] = useState<string | null>(null)
  const auto = useAutosave({
    graph, revision: workflow.draftRevision,
    // Cả đợt lưu được đăng ký (kể cả lần gửi bản mới sau đó và sau khi Editor đóng) để mở lại canvas đợi xong.
    wrap: (run) => trackSave(id, run),
    // Lưu xong thì cập nhật cache ['workflow', id] (huỷ lần tải đang bay để nó không ghi đè bản vừa lưu).
    save: async (g, revision) => {
      const r = await rpc.workflows.saveDraft({ id, graph: g, revision })
      const qk = ['workflow', id]
      // Huỷ lần tải đang bay (có thể trả bản trước khi lưu) rồi ghi bản vừa lưu; lần tải bị huỷ do refresh() (đổi tên, bật, xuất bản) thì tải lại.
      const st = qc.getQueryState(qk)
      const refetch = st?.fetchStatus === 'fetching' || !!st?.isInvalidated
      await qc.cancelQueries({ queryKey: qk })
      qc.setQueryData(qk, (old: WorkflowDetail | undefined) => (old ? { ...old, draft: g, draftRevision: r.revision } : old))
      if (refetch) void qc.invalidateQueries({ queryKey: qk })
      return r.revision
    },
    onStale: (latest) => { if (!staleOn.current || !staleEntry.current) staleEntry.current = newKeptId('stale'); upsertKept(uid, id, staleEntry.current, latest); syncKept(); setStale(true) },
    // Bản "rời trang" chỉ xoá khi chính đợt lưu của nó thành công; bản STALE chỉ mất khi Khôi phục hay Bỏ.
    onLeaveDirty: (latest) => upsertKept(uid, id, leaveEntry.current, latest),
    onClean: () => { removeKept(uid, id, leaveEntry.current); syncKept() },
  })
  // Đang chờ "Tải bản mới": mọi sửa thêm đều cập nhật bản giữ, để bản giữ luôn là bản sửa mới nhất.
  useEffect(() => {
    if (!stale) return
    // Chỉ giữ bản khi thực sự có thay đổi chưa lưu (chạy STALE sau khi đã lưu hết thì không có gì để giữ).
    if (!staleEntry.current && auto.isDirty()) staleEntry.current = newKeptId('stale')
    if (staleEntry.current) { upsertKept(uid, id, staleEntry.current, graph); syncKept() }
  }, [stale, graph, id])
  const [loadEpoch, setLoadEpoch] = useState(0)
  // Vừa hoàn tác nháp: focus về canvas trong effect SAU khi hộp đã gỡ (hộp trả focus về nút cũ lúc gỡ; nút đó đã biến mất).
  const [focusCanvas, setFocusCanvas] = useState(false)
  useEffect(() => { if (focusCanvas) { document.querySelector<HTMLElement>('.wf-canvas')?.focus(); setFocusCanvas(false) } }, [focusCanvas])
  // Ô đang có chữ gõ dở (JSON lỗi, điều kiện chưa đủ) do các form báo lên.
  const typingSet = useRef(new Set<string>())
  const typingReg = useMemo(() => ({ report: (k: string, on: boolean) => { if (on) typingSet.current.add(k); else typingSet.current.delete(k) } }), [])
  /**
   * Tải nháp mới nhất từ máy chủ. true khi đã nạp; lỗi thì bật băng "Có người vừa sửa" (kèm lời lỗi) và trả false.
   * `silent`: tự tải ngầm; nếu trong lúc chờ người dùng đã sửa (canvas bẩn hay còn chữ gõ dở) thì KHÔNG đè: bật băng, bản đang sửa được giữ.
   */
  const loadNewest = async (silent = false): Promise<boolean> => {
    setReloading(true); setReloadErr(null)
    try {
      const fresh = await rpc.workflows.get({ id })
      if (silent && (auto.isDirty() || typingSet.current.size > 0)) { staleEntry.current = null; setStale(true); return false }
      const g = graphIdsToNames(fresh.draft)
      dispatch({ t: 'load', graph: g })
      auto.reset(g, fresh.draftRevision)
      setLoadEpoch((n) => n + 1)
      qc.setQueryData(['workflow', id], fresh)
      void qc.invalidateQueries({ queryKey: ['workflow-backups', id] })
      setStale(false)
      return true
    } catch (e) { setReloadErr(errText(e, 'Không tải được bản mới. Thử lại sau.')); setStale(true); return false } finally { setReloading(false) }
  }
  // Máy chủ có nháp mới hơn bản đã lưu của canvas (bot hay người khác vừa sửa, canvas tải lại ngầm): đợi đợt lưu đang chạy xong rồi mới so (lần lưu của chính mình không phải "người khác"); canvas sạch thì tự tải, còn sửa dở thì bật băng.
  useEffect(() => {
    const rev = workflow.draftRevision
    if (staleOn.current) return
    let live = true
    void (async () => {
      await auto.inFlight()
      if (!live || rev <= auto.currentRevision() || staleOn.current) return
      if (auto.isDirty() || typingSet.current.size > 0) { staleEntry.current = null; setStale(true) } else await loadNewest(true)
    })()
    return () => { live = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflow.draftRevision])
  // Khôi phục hay Bỏ chỉ xử lý bản mới nhất; bản cũ hơn (nếu còn) hiện tiếp để chọn.
  const resolveKept = () => { if (keptList[0]) removeKept(uid, id, keptList[0].id); syncKept() }
  const restoreMine = () => { if (!kept) return; dispatch({ t: 'load', graph: kept, keepHistory: true }); resolveKept() }
  const dropMine = () => resolveKept()

  // ---- tên, trạng thái, xuất bản ----
  const [name, setName] = useState(workflow.name)
  const [nameErr, setNameErr] = useState<string | null>(null)
  const [status, setStatus] = useState(workflow.status)
  const [published, setPublished] = useState(workflow.currentVersion != null)
  useEffect(() => { setStatus(workflow.status); setPublished(workflow.currentVersion != null) }, [workflow.status, workflow.currentVersion?.id])
  // Ghim theo mã bước. Tab Dữ liệu thử sửa ghim rồi báo lên đây; cache workflow cũng được cập nhật để mở lại canvas không thấy ghim cũ.
  const [pins, setPins] = useState<Record<string, unknown>>(workflow.pins)
  useEffect(() => { setPins(workflow.pins) }, [workflow.pins])
  const onPins = async (next: Record<string, unknown>) => {
    setPins(next)
    // Huỷ lần tải đang bay (có thể trả ghim cũ) rồi ghi ghim vừa lưu; lần tải bị huỷ do refresh() thì tải lại.
    const qk = ['workflow', id]
    const st = qc.getQueryState(qk)
    const refetch = st?.fetchStatus === 'fetching' || !!st?.isInvalidated
    await qc.cancelQueries({ queryKey: qk })
    qc.setQueryData(qk, (old: WorkflowDetail | undefined) => (old ? { ...old, pins: next } : old))
    if (refetch) void qc.invalidateQueries({ queryKey: qk })
  }
  // Chữ đã gõ trong các hộp (đóng nhầm không mất) và lần thử bước đang chạy theo từng bước (quay lại bước thì nối lại thăm dò).
  const noteRef = useRef('')
  const testDraft = useRef<{ sig: string; vals: Record<string, string | boolean>; json: string } | null>(null)
  const stepRuns = useRef(new Map<string, string>())
  const lastVersionId = useRef(workflow.currentVersion?.id ?? null)
  useEffect(() => { lastVersionId.current = workflow.currentVersion?.id ?? null }, [workflow.currentVersion?.id])
  /** Dữ liệu thử của mọi bước phải lấy lại sau một lần chạy thử, hay khi quay lại tab canvas. */
  const staleTestData = () => markTestDataStale(qc, id)
  const pinDrafts = useRef(new Map<string, string>())
  const auth = useAuth()
  useEffect(() => { if (active) staleTestData() }, [active])
  // Sang tab khác thì ô tên (nằm trên thanh đầu trang) bị gỡ, không có blur: lưu tên đang sửa ngay.
  useEffect(() => { if (!active) void commitName() }, [active])
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['workflow', id] }); void qc.invalidateQueries({ queryKey: ['workflows'] }) }
  const [notice, setNotice] = useState<string | null>(null)
  /** Thêm bước, dán, nối khi đã đủ giới hạn: báo bằng chữ thay vì không làm gì. */
  const dispatchLimited = (a: { t: 'add'; kind: StepKind; pos: { x: number; y: number }; from?: { stepId: string; port: string } } | { t: 'paste'; steps: Step[]; edges: Edge[]; at: { x: number; y: number } } | { t: 'connect'; from: string; port: string; to: string }) => {
    const g = stateRef.current.graph
    // Song song kéo theo một bước Gộp (thêm hay dán).
    const addsSteps = a.t === 'add' ? (a.kind === 'flow.parallel' ? 2 : 1) : a.t === 'paste' ? pasteSize(a.steps) : 0
    const addsEdges = a.t === 'add' ? (a.from ? 1 : 0) : a.t === 'paste' ? a.edges.length : g.edges.some((e) => e.from === a.from && e.port === a.port) ? 0 : 1
    if (g.steps.length + addsSteps > WORKFLOW_LIMITS.steps) { setNotice(`Workflow đã đủ ${WORKFLOW_LIMITS.steps} bước, hãy xoá bớt bước trước khi thêm.`); return }
    if (g.edges.length + addsEdges > MAX_EDGES) { setNotice(`Workflow đã đủ ${MAX_EDGES} đường nối, hãy xoá bớt đường nối trước khi thêm.`); return }
    dispatch(a)
  }
  const [key, setKey] = useState<string | null>(null)
  const [topErr, setTopErr] = useState<string | null>(null)

  const nameCancel = useRef(false)
  /** Tên đang gửi: blur và đổi tab cùng lúc không gửi đôi. */
  const renaming = useRef<string | null>(null)
  const commitName = async () => {
    if (nameCancel.current) { nameCancel.current = false; return }
    const n = name.trim()
    if (n === workflow.name) { setName(workflow.name); setNameErr(null); return }
    if (!n || n.length > 80) { setNameErr('Tên workflow phải từ 1 đến 80 ký tự.'); setName(workflow.name); return }
    if (renaming.current === n) return
    renaming.current = n
    try { await rpc.workflows.rename({ id, name: n }); setNameErr(null); refresh() } catch (e) { setNameErr(errText(e, 'Không đổi được tên.')); setName(workflow.name) } finally { renaming.current = null }
  }

  /** Thao tác ghi của một phiên bản người dùng đã thấy (để đánh dấu chỗ đổi khi lệch phiên bản); không đọc được thì bỏ đánh dấu. */
  const seenWrites = (versionId?: string | null): Promise<ConsentWrite[] | undefined> => (versionId ? rpc.workflows.writesOf({ id, versionId }).then((x) => x as ConsentWrite[]).catch(() => undefined) : Promise.resolve(undefined))
  /** Máy chủ đòi đồng ý (NEED_CONSENT) khi bật hay chạy: hộp đồng ý, đồng ý xong thì làm lại với khoá. */
  // Danh sách thao tác ghi máy chủ trả khi Xuất bản đòi đồng ý (thay danh sách trong hộp).
  const [pubNeed, setPubNeed] = useState<ConsentWrite[] | null>(null)
  const [need, setNeed] = useState<{ writes: ConsentWrite[]; go(consent: ConsentGiven[]): Promise<void>; /** Danh sách đã đọc trước khi phiên bản đổi (STALE): để đánh dấu chỗ mới, chỗ đổi tham số. */ before?: ConsentWrite[] | undefined; notice?: string } | null>(null)
  const toggle = useMutation({
    // versionId do nơi gọi chốt (lần bấm đầu lấy bản đã thấy; lần đồng ý lại dùng đúng bản của lúc mở hộp, không lấy bản mới hơn).
    mutationFn: (v: { on: boolean; consent?: ConsentGiven[]; versionId?: string | null }) => (v.on ? rpc.workflows.enable({ id, ...(v.versionId ? { versionId: v.versionId } : {}), ...(v.consent?.length ? { consent: v.consent } : {}) }) : rpc.workflows.disable({ id })),
    onMutate: () => setTopErr(null),
    onSuccess: (r, { on }) => {
      setStatus(on ? 'on' : 'off'); refresh(); setNeed(null)
      const secret = (r as { webhookKey?: string | null }).webhookKey
      if (on && secret) setKey(secret)
    },
    onError: (e, v) => {
      const w = needConsent(e)
      if (w) { setNeed({ writes: w, go: async (consent) => { setNeed(null); toggle.mutate({ on: true, consent, versionId: v.versionId }) } }); return }
      // Bản hiện hành đã đổi từ lúc bạn mở: tải lại để công tắc và nút theo bản mới, bạn xem lại rồi bật.
      if (isStale(e)) {
        refresh()
        // Bản mới có thao tác ghi: mở lại hộp với danh sách của bản mới, ô đồng ý bỏ trống. Đồng ý xong bật đúng bản hiện hành (chữ ký đã gắn với bản đó).
        const fresh = staleWrites(e)
        if (fresh) {
          void seenWrites(v.versionId).then((before) => setNeed({ writes: fresh, before, notice: 'Workflow vừa có phiên bản mới. Hãy đọc lại danh sách thao tác ghi và đồng ý lại.', go: async (consent) => { setNeed(null); toggle.mutate({ on: true, consent, versionId: staleVersionId(e) }) } }))
          return
        }
        setTopErr('Workflow vừa có bản xuất bản mới nên chưa bật. Đã tải lại, hãy xem rồi bật lại.'); return
      }
      setTopErr(errText(e, 'Không đổi được trạng thái workflow.'))
    },
  })

  const [dlg, setDlg] = useState<null | 'publish' | 'test' | 'run'>(null)
  const [dlgBusy, setDlgBusy] = useState(false)
  const [dlgErr, setDlgErr] = useState<string | null>(null)
  const [dlgIssues, setDlgIssues] = useState<GraphIssue[]>([])
  const closeDlg = () => { setPubNeed(null); setDlg(null); setDlgErr(null); setDlgIssues([]) }
  const selectStep = (stepId: string) => {
    dispatch({ t: 'select', ids: [stepId] })
    setDrawer('panel')
    requestAnimationFrame(() => { try { void flow.fitView({ nodes: [{ id: stepId }], duration: 200, maxZoom: 1.2 }) } catch { /* canvas chưa sẵn sàng */ } })
  }
  const pickIssue = (stepId: string) => { closeDlg(); selectStep(stepId) }
  /** Lưu nháp xong rồi mới đi tiếp; chưa lưu được thì báo, không đi. */
  const savedFirst = async (): Promise<boolean> => {
    if (await auto.flush()) return true
    setDlgErr('Chưa lưu được bản nháp, nên chưa thể tiếp tục. Kiểm tra trạng thái lưu ở thanh trên rồi thử lại.')
    return false
  }
  /** Nháp trên máy chủ đã đổi từ lúc bạn mở (người khác lưu trước): hiện băng "Tải bản mới" và giữ bản đang sửa. */
  const staleDraft = (e: unknown): boolean => { if (!isStale(e)) return false; staleEntry.current = null; setStale(true); return true }
  const publish = async (note: string, consent?: ConsentGiven[]) => {
    setDlgBusy(true); setDlgErr(null); setDlgIssues([])
    try {
      if (!(await savedFirst())) return
      const r = await rpc.workflows.publish({ id, note: note || null, revision: auto.currentRevision(), ...(consent?.length ? { consent } : {}) })
      lastVersionId.current = r.versionId
      noteRef.current = ''
      void qc.invalidateQueries({ queryKey: ['workflow-versions', id] })
      // Bản xuất bản mới ghim lại workflow con: báo "Đang dùng vX, đã có vY" theo bản mới.
      void qc.invalidateQueries({ queryKey: ['workflow-child-updates', id] })
      setPublished(true); closeDlg(); refresh(); setNotice(`Đã xuất bản phiên bản ${r.version}.`)
      if (r.webhookKey) setKey(r.webhookKey)
    } catch (e) {
      // Nháp đã đổi: hộp hiện danh sách thao tác ghi của nháp mới (ô đồng ý trống, chỗ mới và chỗ đổi tham số được đánh dấu).
      if (isStale(e)) { const fresh = staleWrites(e); if (fresh) setPubNeed(fresh) }
      if (staleDraft(e)) { setDlgErr('Có người vừa sửa workflow này nên chưa xuất bản. Bấm "Tải bản mới" ở băng phía trên, xem lại rồi xuất bản.'); return }
      if (isNetworkErr(e)) {
        // Đứt mạng có thể đã tạo phiên bản: làm tươi danh sách phiên bản và bản con đang ghim.
        void qc.invalidateQueries({ queryKey: ['workflow-versions', id] })
        void qc.invalidateQueries({ queryKey: ['workflow-child-updates', id] })
        // Chưa biết đã xuất bản chưa. Đọc lại; chỉ coi là xong khi có phiên bản mới đúng của mình (người xuất bản và ghi chú khớp).
        const unsure = 'Mất kết nối khi xuất bản, chưa rõ đã xuất bản chưa. Hãy xem tab Phiên bản trước khi bấm Xuất bản lại; ghi chú của bạn vẫn được giữ.'
        try {
          const fresh = await rpc.workflows.get({ id })
          const cur = fresh.currentVersion
          if (cur && cur.id !== lastVersionId.current) {
            const [list, me] = await Promise.all([rpc.workflows.versions.list({ id }), auth.session().catch(() => null)])
            const v = list.find((x) => x.id === cur.id)
            if (v && me && v.publishedBy.id === me.user.id && (v.note ?? '') === (note || '')) {
              lastVersionId.current = cur.id; noteRef.current = ''
              const hook = fresh.draft.steps.some((s) => s.kind === 'trigger.webhook')
              setPublished(true); closeDlg(); refresh()
              setNotice(`Đã xuất bản phiên bản ${cur.version}.${hook ? ' Mất kết nối nên chưa nhận được khoá webhook; nếu cần khoá, hãy xoay khoá ở bước kích hoạt.' : ''}`)
              return
            }
            setDlgErr(unsure)
            return
          }
          setDlgErr('Mất kết nối khi xuất bản, chưa rõ đã xuất bản chưa. Đã đọc lại và chưa thấy phiên bản mới, bạn có thể bấm Xuất bản để thử lại.')
        } catch { setDlgErr(unsure) }
        return
      }
      const w = needConsent(e)
      if (w) { setPubNeed(w); setDlgErr('Danh sách thao tác ghi đã đổi, hãy đọc lại và đồng ý lại.'); return }
      const list = issuesOf(e)
      setDlgIssues(list)
      setDlgErr(list.length ? 'Workflow chưa hợp lệ, cần sửa các chỗ sau trước khi xuất bản.' : errText(e, 'Không xuất bản được.'))
    } finally { setDlgBusy(false) }
  }
  const effects = useMemo(() => effectNames(graph.steps), [graph])
  const running = useRef(false)
  const trigStep = useMemo(() => graph.steps.find((s) => isTriggerKind(s.kind)), [graph.steps])
  const inputMode = triggerInputMode(trigStep)
  const runTest = async (input: Record<string, unknown>) => {
    if (running.current) return
    running.current = true
    setDlgBusy(true); setDlgErr(null); setDlgIssues([])
    try {
      if (!(await savedFirst())) return
      const r = await rpc.workflows.runs.test({ id, input, revision: auto.currentRevision() })
      testDraft.current = null; staleTestData()
      void qc.invalidateQueries({ queryKey: ['workflow-runs', id] })
      closeDlg(); navigate(workflowPath(id, 'runs', r.runId))
    } catch (e) {
      if (staleDraft(e)) { setDlgErr('Có người vừa sửa workflow này nên chưa chạy thử. Bấm "Tải bản mới" ở băng phía trên, xem lại rồi chạy thử.'); return }
      // Đứt mạng có thể đã tạo lần chạy: làm tươi lịch sử để thấy nó.
      if (isNetworkErr(e)) void qc.invalidateQueries({ queryKey: ['workflow-runs', id] })
      const list = issuesOf(e)
      setDlgIssues(list)
      // Đứt mạng: không kết luận lần chạy thất bại (có thể đã được tạo); hộp giữ lại để thử lại sau khi xem Lịch sử chạy.
      setDlgErr(list.length ? 'Workflow chưa hợp lệ, cần sửa các chỗ sau trước khi chạy thử.'
        : isNetworkErr(e) ? 'Mất kết nối khi gửi yêu cầu chạy thử, chưa rõ lần chạy đã được tạo hay chưa. Hãy xem tab Lịch sử chạy trước, rồi bấm Chạy thử để thử lại.'
          : errText(e, 'Không chạy thử được.'))
    } finally { setDlgBusy(false); running.current = false }
  }
  // Nút Chạy (chạy thật): theo kích hoạt của PHIÊN BẢN đã xuất bản (không phải nháp). Server cho chạy khi đã xuất bản và chưa lưu trữ (tắt vẫn chạy tay được).
  const curVer = workflow.currentVersion
  const pubVer = useQuery({ queryKey: ['workflow-version', curVer?.id], queryFn: () => rpc.workflows.versions.get({ versionId: curVer!.id }), enabled: !!curVer && !workflow.archivedAt, staleTime: Infinity, placeholderData: keepPreviousData })
  const pubTrigger = pubVer.data ? triggerOf(pubVer.data.graph) : null
  const canRunReal = !!curVer && !workflow.archivedAt && pubTrigger?.kind === 'trigger.manual'
  const realDraft = useRef<typeof testDraft.current>(null)
  // Bản mới (sau STALE hay người khác xuất bản) không chạy tay được nữa: đóng hộp Chạy và báo, thay vì để hộp trống.
  const runLoadErr = dlg === 'run' && pubVer.isError
  const runGone = dlg === 'run' && !pubVer.isError && !canRunReal && (!curVer || !!workflow.archivedAt || (pubVer.isSuccess && !pubVer.isPlaceholderData))
  useEffect(() => {
    if (runLoadErr) { closeDlg(); setNotice('Chưa tải được bản đã xuất bản mới nên hộp Chạy đã đóng. Bấm Thử lại ở thanh trên rồi mở lại.') }
    else if (runGone) { closeDlg(); realDraft.current = null; setNotice('Workflow vừa đổi và bản hiện tại không chạy tay được nữa, nên hộp Chạy đã đóng.') }
  }, [runGone, runLoadErr])
  /** Mã chống trùng của lần mở hộp Chạy: bấm lại sau lỗi mạng không tạo lần chạy thứ hai. */
  const runReq = useRef<string | null>(null)
  /** Danh sách thao tác ghi người dùng đã đọc ở bản trước khi STALE: hộp đồng ý của lần Chạy kế đánh dấu chỗ mới, chỗ đổi tham số. */
  const staleBefore = useRef<ConsentWrite[] | undefined>(undefined)
  const runReal = async (input: Record<string, unknown>, consent?: ConsentGiven[]) => {
    if (running.current) return
    running.current = true
    setDlgBusy(true); setDlgErr(null); setDlgIssues([])
    try {
      const r = await rpc.workflows.runs.start({ id, input, versionId: curVer!.id, requestId: (runReq.current ??= crypto.randomUUID()), ...(consent?.length ? { consent } : {}) })
      realDraft.current = null; runReq.current = null
      void qc.invalidateQueries({ queryKey: ['workflows'] }); void qc.invalidateQueries({ queryKey: ['workflow-runs', id] })
      closeDlg(); navigate(workflowPath(id, 'runs', r.runId))
    } catch (e) {
      const w = needConsent(e)
      if (w) { setNeed({ writes: w, before: staleBefore.current, go: async (c) => { setNeed(null); staleBefore.current = undefined; await runReal(input, c) } }); return }
      // Bản đã xuất bản vừa đổi: tải lại workflow để hộp theo bản mới, giữ hộp và chữ đã gõ cho người dùng xem lại.
      if (isStale(e)) {
        void qc.invalidateQueries({ queryKey: ['workflow', id] }); void qc.invalidateQueries({ queryKey: ['workflow-version'] })
        // Bản mới có thao tác ghi: quay về hộp Chạy với các trường của bản mới (đã tải lại); bấm Chạy lại thì máy chủ đòi đồng ý của bản mới và hộp đồng ý đánh dấu chỗ đổi.
        if (staleWrites(e)) staleBefore.current = await seenWrites(curVer!.id)
        setDlgErr('Workflow vừa có bản mới. Hãy xem lại các trường (đã tải bản mới) rồi bấm Chạy lại.')
        return
      }
      // Đứt mạng có thể đã tạo lần chạy: làm tươi lịch sử để thấy nó.
      if (isNetworkErr(e)) void qc.invalidateQueries({ queryKey: ['workflow-runs', id] })
      // Đứt mạng: chưa rõ lần chạy đã được tạo hay chưa (chạy thật có tác dụng thật), nên chỉ về Lịch sử chạy xem trước, không tự thử lại.
      setDlgErr(isNetworkErr(e) ? 'Mất kết nối khi gửi yêu cầu chạy, chưa rõ lần chạy đã được tạo hay chưa. Hãy xem tab Lịch sử chạy trước, rồi mới bấm Chạy lại nếu chưa thấy.' : errText(e, 'Không chạy được.'))
    } finally { setDlgBusy(false); running.current = false }
  }
  const startTest = () => { if (running.current) return; setDlg('test'); setDlgErr(null); setDlgIssues([]); if (effects.length === 0 && inputMode === 'none') void runTest({}) }

  /** Chép phiên bản sang nháp: lưu nháp trước để có revision đúng, ghi đè, rồi nạp đồ mới (xoá hoàn tác) và đồng bộ revision tự lưu. */
  const restoreVersion = async (v: RestoreInput) => {
    if (!(await auto.flush())) throw new Error('Chưa lưu được bản nháp nên chưa thể chép. Kiểm tra trạng thái lưu ở thanh trên rồi thử lại.')
    let r: { revision: number }
    try { r = await rpc.workflows.versions.restoreToDraft({ id, versionId: v.id, revision: auto.currentRevision() }) } catch (e) {
      // Có người vừa sửa: cho người dùng thấy băng "Tải bản mới" (giữ bản đang sửa để chép lại) thay vì chỉ lời báo trong hộp.
      if (isStale(e)) { staleEntry.current = null; setStale(true) }
      throw e
    }
    let draft: Graph = v.graph
    let revision = r.revision
    try { const fresh = await rpc.workflows.get({ id }); draft = fresh.draft; revision = fresh.draftRevision } catch { /* dùng đồ của phiên bản và revision vừa trả */ }
    const g = graphIdsToNames(draft)
    dispatch({ t: 'load', graph: g })
    auto.reset(g, revision)
    setStale(false)
    qc.setQueryData(['workflow', id], (old: WorkflowDetail | undefined) => (old ? { ...old, draft, draftRevision: revision } : old))
    refresh(); closeDlg(); setNotice(`Đã chép phiên bản ${v.version} sang bản nháp.`)
  }
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(null), 6000); return () => clearTimeout(t) }, [notice])

  // ---- thêm bước ----
  const [drawer, setDrawer] = useState<null | 'palette' | 'panel'>(null)
  const [pop, setPop] = useState<null | { stepId: string; port: string; label: string; left: number; top: number }>(null)
  const connected = useMemo(() => new Set(graph.edges.map((e) => `${e.from}\u0000${e.port}`)), [graph.edges])
  const freePos = () => {
    const ys = graph.steps.map((s) => s.pos.y)
    const trig = graph.steps.find((s) => isTriggerKind(s.kind))
    return { x: trig?.pos.x ?? 0, y: ys.length ? Math.max(...ys) + 140 : 0 }
  }
  const pickFromPanel = (kind: StepKind) => {
    setDrawer(null)
    if (isTriggerKind(kind)) { dispatch({ t: 'replaceTrigger', kind }); return }
    const cur = selected.length === 1 ? graph.steps.find((s) => s.id === selected[0]) : undefined
    const free = cur ? portsFor(cur).find((p) => !connected.has(`${cur.id}\u0000${p.key}`)) : undefined
    dispatchLimited({ t: 'add', kind, pos: freePos(), ...(cur && free ? { from: { stepId: cur.id, port: free.key } } : {}) })
  }
  const pickFromPopover = (kind: StepKind) => {
    if (!pop) return
    focusSel.current = true
    dispatchLimited({ t: 'add', kind, pos: freePos(), from: { stepId: pop.stepId, port: pop.port } })
    setPop(null)
  }
  const stepCtx = useMemo(() => ({
    readOnly,
    select: (sid: string) => dispatch({ t: 'select', ids: [sid] }),
    openAdd: (a: { stepId: string; port: string; label: string; el: HTMLElement }) => {
      const r = a.el.getBoundingClientRect()
      setPop({ stepId: a.stepId, port: a.port, label: a.label, left: Math.max(8, Math.min(r.left, window.innerWidth - 300)), top: Math.min(r.bottom + 6, Math.max(8, window.innerHeight - 380)) })
    },
  }), [readOnly])

  // ---- canvas ----
  // Bước bot vừa thêm hoặc đổi (Xem thay đổi → Tô trên canvas).
  const [diffMark, setDiffMark] = useState<DiffMark | null>(null)
  const [drag, setDrag] = useState<Record<string, { x: number; y: number }> | null>(null)
  const [selEdge, setSelEdge] = useState<string | null>(null)
  // Kích thước đã đo giữ theo mã bước (từ change `dimensions`), để dựng lại node không làm canvas đo lại và nháy.
  const [measured, setMeasured] = useState<Record<string, { width: number; height: number }>>({})
  const dataCache = useRef(new Map<string, { step: Step; key: string; data: StepNodeData }>())
  const nodeCache = useRef(new Map<string, { data: StepNodeData; key: string; node: StepFlowNode }>())
  // Dữ liệu thẻ (tên, tóm tắt, cổng…) tách khỏi vị trí: kéo thả chỉ đổi node, `data` giữ nguyên nên StepNode (memo) không vẽ lại.
  const nodes: StepFlowNode[] = useMemo(() => {
    const nextData = new Map<string, { step: Step; key: string; data: StepNodeData }>()
    const nextNode = new Map<string, { data: StepNodeData; key: string; node: StepFlowNode }>()
    const out = graph.steps.map((s) => {
      const sel = selected.includes(s.id)
      const summary = summaryOf(s, ctx)
      const warn = missingConfig(s)
      const ports = portsFor(s).map((p) => ({ ...p, connected: connected.has(`${s.id}\u0000${p.key}`) }))
      const diff: 'added' | 'changed' | null = diffMark?.added.includes(s.id) ? 'added' : diffMark?.changed.includes(s.id) ? 'changed' : null
      const dKey = `${sel}|${diff}|${summary}|${warn}|${ports.map((p) => `${p.key}:${p.label}:${p.connected}`).join(',')}`
      const pd = dataCache.current.get(s.id)
      const data: StepNodeData = pd && pd.step === s && pd.key === dKey ? pd.data : { step: s, summary, warn, selected: sel, ports, diff }
      nextData.set(s.id, { step: s, key: dKey, data })
      const pos = drag?.[s.id] ?? s.pos
      const m = measured[s.id]
      const nKey = `${pos.x},${pos.y}|${sel}|${m?.width},${m?.height}`
      const pn = nodeCache.current.get(s.id)
      if (pn && pn.data === data && pn.key === nKey) { nextNode.set(s.id, pn); return pn.node }
      const node: StepFlowNode = { id: s.id, type: 'step', position: pos, selected: sel, focusable: false, initialWidth: 220, initialHeight: 120, ...(m ? { measured: m } : {}), data }
      nextNode.set(s.id, { data, key: nKey, node })
      return node
    })
    dataCache.current = nextData
    nodeCache.current = nextNode
    return out
  }, [graph.steps, drag, selected, ctx, connected, measured, diffMark])
  // Đường ảo (nét đứt, không chọn được): cổng chưa nối trong nhánh Song song đi thẳng tới Gộp (spec mục 9).
  const virtual = useMemo(() => openBranchEdges(graph), [graph])
  const edges: FlowEdge[] = useMemo(() => [
    ...graph.edges.map((e) => ({
      id: `${e.from}:${e.port}`, source: e.from, sourceHandle: e.port, target: e.to, type: 'smoothstep', selected: selEdge === `${e.from}:${e.port}`,
      markerEnd: { type: MarkerType.ArrowClosed, color: selEdge === `${e.from}:${e.port}` ? 'var(--text)' : 'var(--faint)' }, interactionWidth: 24, ariaLabel: 'Đường nối giữa hai bước',
    })),
    ...virtual.map((e) => ({
      id: `v:${e.from}:${e.port}`, source: e.from, sourceHandle: e.port, target: e.to, type: 'smoothstep', className: 'wf-edge-virtual', selectable: false, focusable: false, deletable: false,
      markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--faint)' }, interactionWidth: 0,
    })),
  ], [graph.edges, virtual, selEdge])
  // Khung nhánh bám vị trí đang kéo và kích thước đã đo của thẻ.
  const posOf = useCallback((sid: string) => drag?.[sid] ?? graph.steps.find((x) => x.id === sid)?.pos ?? { x: 0, y: 0 }, [drag, graph.steps])
  const sizeOf = useCallback((sid: string) => measured[sid] ?? { width: 220, height: 120 }, [measured])

  const onNodesChange = useCallback((changes: NodeChange<StepFlowNode>[]) => {
    const sel = new Set(stateRef.current.selected)
    let selChanged = false
    for (const c of changes) {
      if (c.type === 'select') { selChanged = true; if (c.selected) sel.add(c.id); else sel.delete(c.id) }
      else if (c.type === 'position' && c.dragging && c.position) { const p = c.position; setDrag((d) => ({ ...d, [c.id]: p })) }
      else if (c.type === 'dimensions' && c.dimensions) {
        const dm = c.dimensions
        setMeasured((m) => (m[c.id]?.width === dm.width && m[c.id]?.height === dm.height ? m : { ...m, [c.id]: { width: dm.width, height: dm.height } }))
      }
    }
    if (selChanged) { dispatch({ t: 'select', ids: [...sel] }); setSelEdge(null) }
  }, [])
  const onConnect: OnConnect = useCallback((c) => {
    if (c.source && c.target && c.sourceHandle) dispatchLimited({ t: 'connect', from: c.source, port: c.sourceHandle, to: c.target })
  }, [])
  const isValidConnection = useCallback((c: { source: string | null; target: string | null; sourceHandle?: string | null }) =>
    !!c.source && !!c.target && !!c.sourceHandle && canConnect(stateRef.current.graph, c.source, c.sourceHandle, c.target), [])
  const onDrop = (e: DragEvent) => {
    const kind = e.dataTransfer.getData(DRAG_TYPE) as StepKind
    if (!kind) return
    e.preventDefault()
    if (isTriggerKind(kind)) { dispatch({ t: 'replaceTrigger', kind }); return }
    const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    dispatchLimited({ t: 'add', kind, pos: { x: Math.round(p.x - 110), y: Math.round(p.y - 20) } })
  }
  const tidy = () => {
    dispatch({ t: 'layout', pos: autoLayout(graph) })
    requestAnimationFrame(() => { try { void flow.fitView({ duration: 250 }) } catch { /* chưa sẵn sàng */ } })
  }

  // ---- chép dán và phím tắt ----
  const clip = useRef<Clip | null>(null)
  const pasteN = useRef(0)
  const copy = async () => {
    const ids = new Set(stateRef.current.selected)
    const g = stateRef.current.graph
    const steps = g.steps.filter((s) => ids.has(s.id) && !isTriggerKind(s.kind))
    if (steps.length === 0) return
    const c: Clip = { steps: structuredClone(steps), edges: g.edges.filter((e) => ids.has(e.from) && ids.has(e.to)) }
    clip.current = c; pasteN.current = 0
    try { await navigator.clipboard?.writeText(JSON.stringify({ [CLIP_MARK]: c })) } catch { /* không có quyền clipboard: dùng bộ nhớ */ }
  }
  const paste = async () => {
    let c = clip.current
    try {
      const t = await navigator.clipboard?.readText()
      const v = t ? GraphZ.safeParse((JSON.parse(t) as Record<string, unknown>)[CLIP_MARK]) : null
      if (v?.success) c = { steps: v.data.steps, edges: v.data.edges }
    } catch { /* đọc không được hoặc không phải bước đã chép: dùng bộ nhớ */ }
    if (!c || c.steps.length === 0) return
    pasteN.current += 1
    const minX = Math.min(...c.steps.map((s) => s.pos.x)); const minY = Math.min(...c.steps.map((s) => s.pos.y))
    dispatchLimited({ t: 'paste', steps: c.steps, edges: c.edges, at: { x: minX + 40 * pasteN.current, y: minY + 40 * pasteN.current } })
  }
  const selEdgeRef = useRef<string | null>(null)
  selEdgeRef.current = selEdge
  // Phím tắt nghe trên document (không phụ thuộc focus đang ở đâu trong trang); bỏ qua khi đang gõ hay có hộp thoại.
  useEffect(() => {
    if (!active || readOnly) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isEditable(e.target)) return
      // Chỉ khi focus ở canvas (hoặc không ở đâu): Backspace trên bảng bên, thanh trên, ô dữ liệu không được xoá bước.
      const inCanvas = e.target === document.body || (e.target instanceof HTMLElement && !!e.target.closest('.wf-canvas'))
      if (e.target instanceof HTMLElement && e.target.closest('[role="dialog"]')) return
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      const mod = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      const sel = stateRef.current.selected
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!inCanvas) return
        const edge = selEdgeRef.current
        if (edge) { const [from, port] = edge.split(':'); dispatch({ t: 'disconnect', from: from!, port: port! }); setSelEdge(null) }
        else if (sel.length) dispatch({ t: 'remove', ids: sel })
        else return
      } else if (mod && k === 'z') dispatch({ t: e.shiftKey ? 'redo' : 'undo' })
      else if (mod && k === 'y') dispatch({ t: 'redo' })
      else if (mod && k === 'c' && !window.getSelection()?.toString()) void copy()
      else if (mod && k === 'v') void paste()
      else return
      e.preventDefault()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [active, readOnly])

  // Thêm bước xong thì đưa focus về thẻ mới (nút "+" vừa bị thay đi nên focus không rơi về body).
  const focusSel = useRef(false)
  useEffect(() => {
    if (!focusSel.current || selected.length !== 1) return
    focusSel.current = false
    const el = document.querySelector<HTMLElement>(`[data-step="${selected[0]}"]`)
    if (el) el.focus()
  }, [selected])

  const selStep = selected.length === 1 ? graph.steps.find((s) => s.id === selected[0]) : undefined
  const saveLabel = auto.status === 'saving' ? 'Đang lưu…' : auto.status === 'saved' ? 'Đã lưu' : auto.status === 'stale' ? 'Chưa lưu' : null

  const bar = (
    <div className="wf-bar" role="toolbar" aria-label="Thanh công cụ workflow">
      {!readOnly && <button type="button" className="icon-btn wf-drawer-btn" aria-label="Mở bảng chọn bước" onClick={() => setDrawer(drawer === 'palette' ? null : 'palette')}><Icon name="plus" /></button>}
      <input className="wf-name-in" aria-label="Tên workflow" readOnly={readOnly} value={name} maxLength={80} autoComplete="off" onChange={(e) => setName(e.target.value)}
        onBlur={() => void commitName()} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { nameCancel.current = true; setName(workflow.name); setNameErr(null); e.currentTarget.blur() } }} />
      <span className="wf-save" role="status" data-state={auto.status}>
        {saveLabel}
        {auto.status === 'error' && <button type="button" className="wf-retry" onClick={auto.retry}>Lưu lỗi, thử lại</button>}
      </span>
      <span className="wf-bar-sp" />
      {!readOnly && <>
        <button type="button" className="icon-btn" aria-label="Hoàn tác" disabled={state.past.length === 0} onClick={() => dispatch({ t: 'undo' })}><Icon name="undo" /></button>
        <button type="button" className="icon-btn wf-redo" aria-label="Làm lại" disabled={state.future.length === 0} onClick={() => dispatch({ t: 'redo' })}><Icon name="undo" /></button>
      </>}
      <button type="button" className="btn-text wf-test" disabled={dlgBusy && dlg === 'test'} onClick={startTest}><Icon name="play" />Chạy thử</button>
      {canRunReal && <button type="button" className="btn-text wf-run" disabled={dlgBusy && dlg === 'run'} onClick={() => { if (running.current) return; runReq.current = crypto.randomUUID(); setDlg('run'); setDlgErr(null); setDlgIssues([]) }}><Icon name="arrow" />Chạy</button>}
      {curVer && !workflow.archivedAt && pubVer.isError && <>
        <button type="button" className="btn-text wf-run" disabled title="Chưa tải được bản đã xuất bản nên chưa chạy được"><Icon name="arrow" />Chạy</button>
        <button type="button" className="btn-text" aria-label="Tải lại bản đã xuất bản" onClick={() => void pubVer.refetch()}>Thử lại</button>
      </>}
      <button type="button" className="btn-primary" onClick={() => { setDlg('publish'); setDlgErr(null); setDlgIssues(validateGraph(graphNamesToIds(graph))) }}>Xuất bản</button>
      <WorkflowMenu id={id} name={workflow.name} canDelete={workflow.canDelete} flush={() => auto.flush()} />
      <label className="wf-sw" title={published ? undefined : 'Xuất bản trước khi bật'}>
        <span className="wf-sw-t" aria-hidden="true">{status === 'on' ? 'Bật' : 'Tắt'}</span>
        <input type="checkbox" className="switch" role="switch" aria-label="Bật workflow" checked={status === 'on'} aria-checked={status === 'on'} disabled={!published || toggle.isPending} onChange={(e) => toggle.mutate({ on: e.target.checked, versionId: lastVersionId.current ?? workflow.currentVersion?.id ?? null })} />
      </label>
    </div>
  )

  return (
    <TypingCtx.Provider value={typingReg}>
    <StepCtx.Provider value={stepCtx}>
      <div className="wf-editor" data-wf-editor>
        {slot ? (active ? createPortal(bar, slot) : null) : bar}
        {(nameErr || topErr || notice) && (
          <p className={nameErr || topErr ? 'form-error wf-msg' : 'wf-msg wf-ok'} role={nameErr || topErr ? 'alert' : 'status'}>
            {nameErr ?? topErr ?? notice}
            {!nameErr && !topErr && notice && <button type="button" className="wf-msg-x" aria-label="Đóng thông báo" onClick={() => setNotice(null)}><Icon name="x" /></button>}
          </p>
        )}
        {stale && (
          <div className="wf-banner" role="alert">
            <span>Có người vừa sửa workflow này.</span>
            <button type="button" className="btn-text" disabled={reloading} onClick={() => void loadNewest()}>Tải bản mới</button>
            {reloadErr && <span className="form-error">{reloadErr}</span>}
          </div>
        )}
        {readOnly && <div className="wf-banner" role="note">Sửa workflow trên máy tính. Trên điện thoại bạn xem được canvas, chạy thử, xuất bản và bật hoặc tắt, nhưng chưa sửa được các bước.</div>}
        {!stale && kept && (
          <div className="wf-banner" role="status">
            <span>{`Bản bạn đang sửa vẫn được giữ trong trình duyệt này${keptList.length > 1 ? ` (còn ${keptList.length - 1} bản cũ hơn)` : ''}.`}</span>
            {!readOnly && <button type="button" className="btn-text" onClick={restoreMine}>Khôi phục bản của tôi</button>}
            <button type="button" className="btn-text" onClick={dropMine}>Bỏ bản đó</button>
          </div>
        )}
        {!readOnly && !stale && (
          <DraftBanner workflowId={id} spaceId={workflow.spaceId} graph={graph} draftRevision={workflow.draftRevision} unsaved={auto.isDirty()} onDiff={setDiffMark} publishedAt={workflow.currentVersion?.createdAt ?? null} onStale={() => { staleEntry.current = null; setStale(true) }}
            prepare={async () => ((await auto.flush()) ? auto.currentRevision() : null)}
            onRestored={async () => { setDiffMark(null); const ok = await loadNewest(); void qc.invalidateQueries({ queryKey: ['workflow-backups', id] }); if (ok) setNotice('Đã hoàn tác về bản trước khi bot sửa.'); setFocusCanvas(true) }} />
        )}
        <div className="wf-cols">
          {!readOnly && (
            <aside className={`wf-palette${drawer === 'palette' ? ' open' : ''}`} aria-label="Bảng chọn bước">
              <Palette draggable onPick={pickFromPanel} />
            </aside>
          )}
          <div className="wf-canvas" tabIndex={-1} role="region" aria-label={`Canvas ${workflow.name}`} onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } }} onDrop={onDrop}>
            <ReactFlow<StepFlowNode>
              nodes={nodes} edges={edges} nodeTypes={nodeTypes} colorMode={colorMode}
              onNodesChange={onNodesChange} onConnect={onConnect} isValidConnection={isValidConnection}
              onNodeDragStop={(_, node, dragged) => {
                const cur = stateRef.current.graph.steps.find((s) => s.id === node.id)
                setDrag(null)
                if (cur) dispatch({ t: 'move', ids: dragged.map((n) => n.id), dx: Math.round(node.position.x - cur.pos.x), dy: Math.round(node.position.y - cur.pos.y) })
              }}
              onEdgeClick={(_, e) => { if (e.id.startsWith('v:')) return; setSelEdge(e.id); dispatch({ t: 'select', ids: [] }) }}
              onPaneClick={() => { setSelEdge(null); dispatch({ t: 'select', ids: [] }); setPop(null) }}
              deleteKeyCode={null} multiSelectionKeyCode={['Shift', 'Meta', 'Control']} selectionOnDrag={!readOnly} panOnDrag={readOnly ? true : [1, 2]} selectionMode={SelectionMode.Partial}
              nodesDraggable={!readOnly} nodesConnectable={!readOnly} elementsSelectable={!readOnly}
              fitView fitViewOptions={FIT} minZoom={0.2} maxZoom={1.5} proOptions={{ hideAttribution: true }}
            >
              <Background />
              <BranchLayer graph={graph} posOf={posOf} sizeOf={sizeOf} readOnly={readOnly} onPick={selectStep} />
              {!readOnly && <MiniMap pannable zoomable ariaLabel="Bản đồ nhỏ của canvas" nodeColor={miniColor} nodeStrokeWidth={0} bgColor="var(--raised)" maskColor="color-mix(in srgb, var(--ground) 70%, transparent)" position="bottom-left" style={{ width: 140, height: 96, marginLeft: 60 }} />}
              <Controls showInteractive={false} />
              {!readOnly && <Panel position="top-right"><button type="button" className="btn-text wf-tidy" onClick={tidy}>Sắp gọn</button></Panel>}
            </ReactFlow>
          </div>
          {!readOnly && (
            <aside className={`wf-side${selStep || drawer === 'panel' ? ' open' : ''}`} aria-label="Cấu hình bước" role="complementary">
              {selStep ? (
                <StepPanel key={`${selStep.id}:${loadEpoch}`} step={selStep} graph={graph} summary={summaryOf(selStep, ctx)} workflow={{ id, spaceId: workflow.spaceId, status, trigger: workflow.trigger }}
                  onConfig={(config) => dispatch({ t: 'config', id: selStep.id, config, at: Date.now() })} onRetry={(on) => dispatch({ t: 'retry', id: selStep.id, on })} onPickTable={(sid, table) => dispatch({ t: 'pickTable', id: sid, table })} onConvertCols={(sid, columns) => dispatch({ t: 'convertCols', id: sid, columns })} onSettle={() => dispatch({ t: 'cfgBreak' })} onRename={(n) => dispatch({ t: 'rename', id: selStep.id, name: n })} onKey={setKey} pins={pins} onPins={(n) => void onPins(n)} pinDraft={pinDrafts.current.get(selStep.id)} onPinDraft={(t) => { if (t == null) pinDrafts.current.delete(selStep.id); else pinDrafts.current.set(selStep.id, t) }} beforeRun={() => auto.flush()} revision={() => auto.currentRevision()} onStale={() => { staleEntry.current = null; setStale(true) }} resumeRunId={stepRuns.current.get(selStep.id) ?? null} active={active} onRunId={(rid) => { if (rid) stepRuns.current.set(selStep.id, rid); else stepRuns.current.delete(selStep.id) }}
                  onRemove={() => dispatch({ t: 'remove', ids: [selStep.id] })} onClose={() => { dispatch({ t: 'select', ids: [] }); setDrawer(null) }} />
              )
                : <p className="wf-side-empty">Chọn một bước trên canvas để xem và sửa cấu hình.</p>}
            </aside>
          )}
        </div>
        {drawer && !readOnly && <button type="button" className="wf-scrim" aria-label="Đóng ngăn" onClick={() => setDrawer(null)} />}
      </div>
      {pop && !readOnly && <PopoverBox pop={pop} onClose={() => setPop(null)} onPick={pickFromPopover} />}
      {/* Hộp Đồng ý nằm trên hộp bên dưới: ẩn hẳn hộp dưới (không unmount, giữ chữ đã nhập) để viền nó không lộ quanh hộp trên. */}
      <div className="wf-under" hidden={!!need}>
      {dlg === 'publish' && <PublishDialog noteRef={noteRef} canRestore={!readOnly} workflowId={id} spaceId={workflow.spaceId} currentVersionId={workflow.currentVersion?.id ?? null} ctx={ctx} busy={dlgBusy} error={dlgErr} issues={dlgIssues} needWrites={pubNeed} flush={() => auto.flush()} onPublish={(n, c) => void publish(n, c)} onPick={pickIssue} onRestore={restoreVersion} onClose={closeDlg} />}
      {dlg === 'test' && (effects.length > 0 || inputMode !== 'none' || dlgErr || dlgIssues.length > 0) && (
        <RunTestDialog draft={testDraft} trigger={trigStep} pin={trigStep ? pins[trigStep.id] : undefined} needConfirm={effects.length > 0} effects={effects} callsChildren={graph.steps.some((x) => x.kind === 'flow.each' || x.kind === 'flow.call')} busy={dlgBusy} error={dlgErr} issues={dlgIssues} onRun={(i) => void runTest(i)} onPick={pickIssue} onClose={closeDlg} />
      )}
      {dlg === 'run' && canRunReal && (
        <RunTestDialog draft={realDraft} real={{ version: curVer!.version }} trigger={pubTrigger ?? undefined} pin={undefined} needConfirm={false} effects={[]} busy={dlgBusy || pubVer.isPlaceholderData} error={dlgErr} issues={[]} onRun={(i) => void runReal(i)} onPick={pickIssue} onClose={closeDlg} />
      )}
      </div>
      {key && active && <KeyDialog name={name || workflow.name} secret={key} onClose={() => setKey(null)} />}
      {/* Vẽ sau cùng: hộp Chạy còn mở lúc máy chủ đòi đồng ý, hộp Đồng ý phải nằm trên nó (cùng lớp thì hộp vẽ sau thắng). */}
      {need && <ConsentDialog writes={need.writes} before={need.before} notice={need.notice} onConfirm={need.go} onClose={() => setNeed(null)} />}
    </StepCtx.Provider>
    </TypingCtx.Provider>
  )
}

/** Bảng chọn bước dạng popover dưới nút "+": Esc hoặc bấm ra ngoài thì đóng. */
function PopoverBox({ pop, onClose, onPick }: { pop: { label: string; left: number; top: number }; onClose(): void; onPick(k: StepKind): void }) {
  const box = useRef<HTMLDivElement>(null)
  useDialogTrap(box, { onClose })
  useEffect(() => {
    const down = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) onClose() }
    document.addEventListener('pointerdown', down)
    return () => document.removeEventListener('pointerdown', down)
  }, [onClose])
  return (
    <div ref={box} className="wf-pop" role="dialog" aria-label={`Thêm bước sau cổng ${pop.label}`} style={{ left: pop.left, top: pop.top }}>
      <Palette excludeTriggers autoFocus onPick={onPick} />
    </div>
  )
}

/** `active` false: Editor đang ẩn (tab Lịch sử): giữ nguyên trạng thái nhưng không nhận phím tắt. */
export default function Editor({ workflow, active = true, uid = 'anon' }: { workflow: WorkflowDetail; active?: boolean; uid?: string }) {
  return <ReactFlowProvider><EditorInner workflow={workflow} active={active} uid={uid} /></ReactFlowProvider>
}
