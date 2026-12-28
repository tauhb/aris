// Bảng bên phải (360px), mở khi chọn một bước: đổi tên, form cấu hình theo loại, nút xoá.
// Hai tab: Cấu hình (form theo loại) và Dữ liệu thử (Task 25: đầu vào/ra lần thử, ghim, "Thử bước này").
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { getPath } from '@aris/contracts/formula'
import { applyTablePick, convertColumnVars, listSource, type FileCols } from '@aris/contracts/workflow-file'
import { canRetry, foldName, graphNamesToIds, isTriggerKind, RESERVED_STEP_NAMES, templatesOf, triggerOf, validateGraph, varsIn, type Graph, type Step, type StepKind } from '@aris/contracts/workflows'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { CATALOG } from './catalog.ts'
import { ApprovalForm } from './forms/ApprovalForm.tsx'
import { ConnectorForm } from './forms/ConnectorForm.tsx'
import { BotTaskForm } from './forms/BotTaskForm.tsx'
import { ClassifyForm } from './forms/ClassifyForm.tsx'
import { IfForm, SwitchForm } from './forms/LogicForms.tsx'
import { SendForm } from './forms/SendForm.tsx'
import { Check, useTable, type FormProps } from './forms/shared.tsx'
import { TableReadForm } from './forms/TableReadForm.tsx'
import { TableWriteForm } from './forms/TableWriteForm.tsx'
import { ChannelForm, FormTriggerForm, MailTriggerForm, ManualForm, ScheduleForm, TableRowForm, WebhookForm } from './forms/TriggerForms.tsx'
import { DelayForm, EmailForm, LinkForm } from './forms/WaitForms.tsx'
import { CallForm } from './forms/CallForm.tsx'
import { CalledForm } from './forms/CalledForm.tsx'
import { EachForm } from './forms/EachForm.tsx'
import { JoinForm, ParallelForm } from './forms/ParallelForm.tsx'
import { ReturnForm } from './forms/ReturnForm.tsx'
import { TransformForm } from './forms/TransformForm.tsx'
import { TestDataTab } from './TestDataTab.tsx'
import { itemOptions, varOptions } from './vars.ts'

const FORMS: Record<StepKind, ComponentType<FormProps>> = {
  'trigger.manual': ManualForm, 'trigger.schedule': ScheduleForm, 'trigger.webhook': WebhookForm, 'trigger.table_row': TableRowForm, 'trigger.channel': ChannelForm, 'trigger.form': FormTriggerForm,
  'bot.task': BotTaskForm, 'logic.if': IfForm, 'logic.switch': SwitchForm, 'ai.classify': ClassifyForm,
  'wait.approval': ApprovalForm, 'wait.delay': DelayForm, 'wait.link': LinkForm, 'wait.email': EmailForm, 'table.write': TableWriteForm, 'send.message': SendForm,
  'table.read': TableReadForm, 'data.transform': TransformForm, 'connector.call': ConnectorForm,
  'trigger.call': CalledForm, 'flow.call': CallForm, 'flow.each': EachForm, 'flow.parallel': ParallelForm, 'flow.join': JoinForm, 'flow.return': ReturnForm,
  'trigger.email': MailTriggerForm,
}

export interface StepPanelProps {
  step: Step
  /** Đồ ở dạng tên (để tính biến dùng được và so tên trùng). */
  graph: Graph
  workflow: { id: string; spaceId: string; /** Trạng thái workflow: link biểu mẫu chỉ có hiệu lực khi đang bật. */ status?: string; trigger: { webhookUrl: string | null; formUrl: string | null } }
  summary: string
  onConfig(config: unknown): void
  /** Công tắc thử lại của bước (chỉ loại bước thử lại được). */
  onRetry?(on: boolean): void
  /** Chọn bảng cho ô trống: chủ áp lên đồ hiện hành (action reducer pickTable), nối lại cột của bước và biến của bước khác. */
  onPickTable?(id: string, table: { id: string; columns: FileCols }): void
  /** Đổi biến `values.<tên>` của kích hoạt dòng bảng thành `cols.<mã>` ở cả đồ. */
  onConvertCols?(id: string, columns: Array<{ id: string; name: string }>): void
  /** Rời khỏi form (blur): lần sửa kế tiếp là một mục lịch sử mới. */
  onSettle?(): void
  onRename(name: string): void
  onRemove(): void
  onClose(): void
  /** Khoá webhook vừa tạo (hiện một lần). */
  onKey(secret: string): void
  /** Ghim của workflow (theo mã bước) và cách cập nhật sau khi lưu. */
  pins: Record<string, unknown>
  onPins(next: Record<string, unknown>): void
  /** Lưu nháp xong rồi mới thử bước; false là chưa lưu được. */
  beforeRun(): Promise<boolean>
  revision?(): number
  onStale?(): void
  /** Lần thử đang chạy của bước (để nối lại thăm dò khi quay lại bước) và nơi ghi nhớ nó. */
  resumeRunId?: string | null
  /** false: canvas đang ẩn (tab Lịch sử), tab dữ liệu thử không tự tải lại. */
  active?: boolean
  onRunId?(runId: string): void
  pinDraft?: string
  onPinDraft?(text: string | null): void
}

/** Lời báo khi tên bước không dùng được; null là hợp lệ. */
export function nameProblem(graph: Graph, id: string, raw: string): string | null {
  const n = raw.trim()
  if (!n) return 'Tên bước không được để trống.'
  if (/[.{}]/.test(n)) return 'Tên bước không được có dấu chấm hoặc dấu ngoặc nhọn.'
  if (n.length > 60) return 'Tên bước tối đa 60 ký tự.'
  if (['Phần tử', 'item'].some((r) => foldName(r) === foldName(n))) return "Tên 'Phần tử' và 'item' dành riêng cho biến của bước Lặp, hãy đặt tên khác."
  if (RESERVED_STEP_NAMES.some((r) => foldName(r) === foldName(n))) return "Tên 'Lần chạy' và 'run' dành riêng cho biến của lần chạy, hãy đặt tên khác."
  if (graph.steps.some((s) => s.id !== id && foldName(s.name) === foldName(n))) return 'Đã có bước khác tên này, hãy đặt tên khác.'
  return null
}

/** Số lần chạy thử gần nhất được gộp lại để gợi ý khoá biến (lần chạy dở dang không có đủ bước, nên lấy nhiều lần). */
const TEST_RUNS_MERGED = 5

/** Đầu ra của vài lần chạy thử gần nhất theo mã bước (lần sau ghi đè lần trước): khoá của chúng thành gợi ý biến. */
function useLastOutputs(workflowId: string): Map<string, unknown> {
  const rpc = useRpc()
  const list = useQuery({ queryKey: ['workflow-test-runs', workflowId], queryFn: () => rpc.workflows.runs.list({ id: workflowId, mode: 'test' }), staleTime: 15_000, retry: false })
  const ids = (list.data?.items ?? []).slice(0, TEST_RUNS_MERGED).map((r) => r.id)
  const runs = useQueries({ queries: ids.map((runId) => ({ queryKey: ['workflow-run-outputs', runId], queryFn: () => rpc.workflows.runs.get({ runId }), staleTime: 15_000, retry: false })) })
  const sig = runs.map((r, i) => `${ids[i]}:${r.dataUpdatedAt}`).join(',')
  return useMemo(() => {
    const m = new Map<string, unknown>()
    // runs đi từ mới tới cũ: duyệt từ cũ tới mới để lần mới nhất ghi đè sau cùng.
    for (const q of [...runs].reverse()) {
      for (const st of [...(q.data?.steps ?? [])].sort((x, y) => x.seq - y.seq)) if (st.status === 'succeeded' && st.output != null) m.set(st.stepId, st.output)
    }
    return m
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig])
}

export function StepPanel({ step, graph, workflow, summary, onConfig, onRetry, onPickTable, onConvertCols, onSettle, onRename, onRemove, onClose, onKey, pins, onPins, beforeRun, revision, onStale, resumeRunId, onRunId, pinDraft, onPinDraft, active = true }: StepPanelProps) {
  const [tab, setTab] = useState<'config' | 'data'>('config')
  // Tab Dữ liệu thử chỉ dựng khi mở lần đầu (đỡ gọi mạng), rồi giữ lại để lần thử đang chạy không mất khi quay về Cấu hình.
  const [dataSeen, setDataSeen] = useState(false)
  const pick = (t: 'config' | 'data') => { setTab(t); if (t === 'data') setDataSeen(true) }
  const tabKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const next = tab === 'config' ? 'data' : 'config'
    pick(next)
    requestAnimationFrame(() => document.getElementById(`wf-tab-${next}`)?.focus())
  }
  const lastOutputs = useLastOutputs(workflow.id)
  const trig = triggerOf(graph)
  const rowTable = trig?.kind === 'trigger.table_row' ? String((trig.config as { tableId?: string } | null)?.tableId ?? '') : ''
  const tableDetail = useTable(rowTable)
  // Cột của bảng mà các bước Tìm dòng đọc: nhãn biến hiện tên cột, chuỗi chèn giữ mã cột.
  const readIds = useMemo(() => [...new Set(graph.steps.flatMap((s) => (s.kind === 'table.read' && typeof (s.config as { tableId?: unknown } | null)?.tableId === 'string' && (s.config as { tableId: string }).tableId ? [(s.config as { tableId: string }).tableId] : [])))], [graph.steps])
  const rpc = useRpc()
  const qc = useQueryClient()
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const graphRef = useRef(graph)
  graphRef.current = graph
  const readTables = useQueries({ queries: readIds.map((tableId) => ({ queryKey: ['table', tableId], queryFn: () => rpc.tables.get({ tableId }), staleTime: 15_000, retry: false })) })
  const readSig = readTables.map((q) => q.dataUpdatedAt).join(',')
  // Cột của bảng kích hoạt (mã và tên): gợi ý `cols.<mã>` và nút đổi biến.
  const rowCols = useMemo(() => (rowTable && tableDetail.data ? new Map([[rowTable, tableDetail.data.columns.filter((c) => !c.archived).map((c) => ({ id: c.id, name: c.name }))]]) : new Map<string, Array<{ id: string; name: string }>>()), [rowTable, tableDetail.data])
  // Số biến `values.<tên>` đổi được sang `cols.<mã>` (chỉ hỏi ở bước kích hoạt dòng bảng). Bảng chưa tải xong thì chưa tính
  // (cột rỗng làm mọi tên cột thành "không đổi được").
  const convertible = useMemo(() => (step.kind === 'trigger.table_row' && rowTable && onConvertCols && rowCols.has(rowTable) ? convertColumnVars(graph, step.id, rowCols.get(rowTable)!) : null), [graph, step.id, step.kind, rowTable, rowCols, onConvertCols])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const readCols = useMemo(() => new Map(readIds.flatMap((id, i) => { const d = readTables[i]?.data; return d ? [[id, d.columns.filter((c) => !c.archived).map((c) => ({ id: c.id, name: c.name }))] as const] : [] })), [readIds, readSig])
  const options = useMemo(() => {
    const cols = new Map<string, string[]>()
    if (rowTable && tableDetail.data) cols.set(rowTable, tableDetail.data.columns.filter((c) => !c.archived).map((c) => c.name))
    return varOptions(graph, step.id, lastOutputs, cols, readCols, rowCols)
  }, [graph, step.id, lastOutputs, rowTable, tableDetail.data, readCols, rowCols])
  // Dữ liệu thử cho công thức: ghim của bước trước được ưu tiên, rồi tới đầu ra lần thử gần nhất.
  // Chỉ đổi khi đổi tên bước, ghim hay đầu ra lần thử (không đổi khi gõ cấu hình), để xem trước công thức không tính lại vô ích.
  const namesSig = graph.steps.map((s) => `${s.id}:${s.name}`).join('|')
  const stepsRef = useRef(graph.steps)
  stepsRef.current = graph.steps
  const sample = useMemo(() => {
    const byName = new Map<string, unknown>()
    for (const s of stepsRef.current) {
      const v = Object.hasOwn(pins, s.id) ? pins[s.id] : lastOutputs.get(s.id)
      if (v !== undefined && v !== null) byName.set(foldName(s.name), v)
    }
    return { has: (n: string) => byName.has(foldName(n)), vars: (r: { stepId: string; path: string[] }) => (byName.has(foldName(r.stepId)) ? getPath(byName.get(foldName(r.stepId)), r.path) : undefined) }
  }, [namesSig, pins, lastOutputs])
  const locked = useMemo(() => new Set(graph.edges.filter((e) => e.from === step.id).map((e) => e.port)), [graph.edges, step.id])
  /** Ô danh sách của Lặp hay duyệt cả lô: cột của bảng nguồn (dòng của Tìm dòng, đi qua `items` của thẻ lô) và gợi ý {{Phần tử.…}} theo cột và dữ liệu thử. */
  const listInfo = (list: string) => {
    const head = (h: string) => graph.steps.find((s) => foldName(s.name) === foldName(h))
    const src = listSource(list, head)
    const tid = src?.kind === 'table.read' ? String((src.config as { tableId?: unknown } | null)?.tableId ?? '') : ''
    const cols = tid ? (readCols.get(tid) ?? null) : null
    const refs = varsIn(list)
    const raw = refs.length === 1 && list.trim() === refs[0]!.raw ? sample.vars(refs[0]!) : undefined
    return { cols, items: itemOptions(cols, Array.isArray(raw) ? raw[0] : undefined) }
  }

  // Mã trường của bước này mà bước khác đang dùng qua {{tên.mã}}: khoá không cho đổi mã.
  const usedKeys = useMemo(() => {
    const me = foldName(step.name)
    const out = new Set<string>()
    for (const o of graph.steps) {
      if (o.id === step.id) continue
      for (const t of templatesOf(o)) for (const v of varsIn(t)) if (foldName(v.stepId) === me && v.path[0]) out.add(v.path[0])
    }
    return out
  }, [graph.steps, step.id, step.name])

  const [name, setName] = useState(step.name)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => { setName(step.name) }, [step.name])
  const commitName = () => {
    const err = nameProblem(graph, step.id, name)
    if (err) { setName(step.name); setProblem(`Chưa đổi tên, giữ "${step.name}". ${err}`); return }
    setProblem(null)
    if (name.trim() !== step.name) onRename(name.trim())
  }

  // Bước ghi qua kết nối thiếu cổng duyệt: báo ngay ở bảng bên (lỗi này không nằm trong cấu hình của bước nên chấm đỏ ở thẻ bước không thấy).
  const needApproval = useMemo(() => {
    if (step.kind !== 'connector.call') return []
    try { return validateGraph(graphNamesToIds(graph)).filter((i) => i.code === 'MISSING_APPROVAL' && i.stepId === step.id).map((i) => i.message) } catch { return [] }
  }, [graph, step.id, step.kind])
  const cfg = (step.config && typeof step.config === 'object' && !Array.isArray(step.config) ? step.config : {}) as Record<string, unknown>
  const Form = FORMS[step.kind]
  const props: FormProps = {
    step, cfg, spaceId: workflow.spaceId, workflowId: workflow.id, trigger: workflow.status !== undefined && workflow.status !== 'on' ? { ...workflow.trigger, formUrl: null } : workflow.trigger, onKey, options, triggerKind: trig?.kind ?? null, locked, usedKeys, sample, graph, listInfo,
    // Ô bảng đang trống: điền bảng và nối lại cột theo tên (bộ lọc, sắp xếp, giá trị giữ nguyên). Trả các cảnh báo để form hiện; null khi không làm được.
    pickTable: async (tableId) => {
      if (!onPickTable) return null
      const t = await qc.fetchQuery({ queryKey: ['table', tableId], queryFn: () => rpc.tables.get({ tableId }), staleTime: 15_000 })
      // Bảng bên phải đã gỡ (đổi bước, xoá bước, tải bản mới) trong lúc chờ: bỏ kết quả, không ghi gì.
      if (!live.current) return []
      const table = { id: tableId, columns: t.columns.filter((c) => !c.archived).map((c) => ({ id: c.id, name: c.name, ...(c.select ? { options: c.select.options.map((o) => ({ id: o.id, label: o.label })) } : {}) })) }
      // Cảnh báo tính trên đồ hiện hành lúc này; việc ghi do reducer làm trên đồ hiện hành của nó.
      const r = applyTablePick(graphRef.current, step.id, table)
      onPickTable(step.id, table)
      return r.warnings
    },
    convert: convertible && (convertible.changed > 0 || convertible.unresolved.length > 0) && onConvertCols ? { count: convertible.changed, unresolved: convertible.unresolved, run: () => onConvertCols(step.id, rowCols.get(rowTable) ?? []) } : undefined,
    set: (patch) => onConfig({ ...cfg, ...patch }),
    replace: (next) => onConfig(next),
  }
  return (
    <>
      <header className="wf-side-head">
        <div className="wf-side-title">
          <span className="wf-side-kind">{CATALOG[step.kind].name}</span>
          <input className="wf-side-name" aria-label="Tên bước" value={name} maxLength={80} autoComplete="off" aria-invalid={problem ? true : undefined}
            onChange={(e) => { setName(e.target.value); setProblem(nameProblem(graph, step.id, e.target.value)) }}
            onBlur={commitName} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { setName(step.name); setProblem(null) } }} />
        </div>
        <button type="button" className="icon-btn wf-side-close" aria-label="Đóng bảng cấu hình" onClick={onClose}><Icon name="x" /></button>
      </header>
      {problem && <p className="form-error wf-side-err" role="alert">{problem}</p>}
      {needApproval.map((m) => <p key={m} className="wf-note warn wf-side-warn"><Icon name="warn" /><span>{m}</span></p>)}
      <div className="wf-side-tabs" role="tablist" aria-label="Phần của bước" onKeyDown={tabKey}>
        {(['config', 'data'] as const).map((t) => (
          <button key={t} type="button" role="tab" id={`wf-tab-${t}`} aria-selected={tab === t} aria-controls={`wf-pane-${t}`} tabIndex={tab === t ? 0 : -1} className="wf-side-tab" onClick={() => pick(t)}>{t === 'config' ? 'Cấu hình' : 'Dữ liệu thử'}</button>
        ))}
      </div>
      <div className="wf-side-body" id="wf-pane-config" role="tabpanel" aria-labelledby="wf-tab-config" hidden={tab !== 'config'} data-slot="step-config" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onSettle?.() }}>
        <p className="wf-side-sum">{summary}</p>
        <Form {...props} />
        {canRetry(step.kind) && (
          <div className="wf-f">
            <Check label="Tự thử lại khi lỗi tạm thời" checked={step.retry !== false} onChange={(v) => onRetry?.(v)} />
            <small className="wf-hint">Khi chạy thật gặp lỗi mạng hay máy chủ bận, bước tự thử lại tối đa 3 lần (sau 30 giây, 2 phút, 10 phút). Chạy thử không tự thử lại.</small>
          </div>
        )}
      </div>
      <div className="wf-side-body" id="wf-pane-data" role="tabpanel" aria-labelledby="wf-tab-data" hidden={tab !== 'data'}>
        {dataSeen && <TestDataTab workflowId={workflow.id} step={step} pins={pins} onPins={onPins} beforeRun={beforeRun} revision={revision} onStale={onStale} resumeRunId={resumeRunId} active={active} onRunId={onRunId} pinDraft={pinDraft} onPinDraft={onPinDraft} />}
      </div>
      {!isTriggerKind(step.kind) && (
        <footer className="wf-side-foot"><button type="button" className="btn-text" onClick={onRemove}><Icon name="trash" />Xoá bước</button></footer>
      )}
    </>
  )
}
