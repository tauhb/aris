// Đồ workflow trong bộ nhớ ở dạng TÊN (graphIdsToNames khi tải, graphNamesToIds khi lưu). Reducer thuần, có hoàn tác và làm lại.
import {
  configIssue, FIXED_PORTS, foldName, graphIdsToNames, graphNamesToIds, isTriggerKind, newStepId, portsOf, RESERVED_STEP_NAMES, STEP_CONFIG, WORKFLOW_LIMITS,
  type Edge, type Graph, type Step, type StepKind,
} from '@aris/contracts/workflows'
import { applyTablePick, convertColumnVars, type FileCols } from '@aris/contracts/workflow-file'
import { CATALOG } from './catalog.ts'

export type Pos = { x: number; y: number }
export type Action =
  | { t: 'add'; kind: StepKind; pos: Pos; from?: { stepId: string; port: string } }
  | { t: 'move'; ids: string[]; dx: number; dy: number } | { t: 'connect'; from: string; port: string; to: string }
  | { t: 'disconnect'; from: string; port: string } | { t: 'remove'; ids: string[] } | { t: 'rename'; id: string; name: string }
  | { t: 'config'; id: string; config: unknown; /** Mốc giờ (ms) của lần sửa: các lần sửa liên tiếp cùng bước cách nhau ≤ 1 giây gộp thành một mục lịch sử. */ at?: number } | { t: 'cfgBreak' } | { t: 'paste'; steps: Step[]; edges: Edge[]; at: Pos }
  /** Công tắc "Tự thử lại khi lỗi tạm thời": mặc định bật (không có khoá); tắt ghi `retry: false`. */
  | { t: 'retry'; id: string; on: boolean }
  /** Chọn bảng cho ô bảng đang trống của bước `id`: điền bảng, nối lại cột theo tên (trên đồ HIỆN HÀNH). Bước không còn hay ô đã có bảng: không đổi gì. */
  | { t: 'pickTable'; id: string; table: { id: string; columns: FileCols } }
  /** Đổi biến `{{Kích hoạt.values.<tên>}}` của bước kích hoạt dòng bảng `id` thành `cols.<mã cột>` ở cả đồ. */
  | { t: 'convertCols'; id: string; columns: Array<{ id: string; name: string }> }
  | { t: 'replaceTrigger'; kind: StepKind } | { t: 'layout'; pos: Record<string, Pos> } | { t: 'load'; graph: Graph; /** true: đưa vào lịch sử (Khôi phục bản của tôi); mặc định xoá lịch sử (bản từ máy chủ). */ keepHistory?: boolean }
export interface EditorState { graph: Graph; past: Graph[]; future: Graph[]; selected: string[]; /** Lần sửa config gần nhất (để gộp lịch sử). Mọi thao tác khác xoá nó. */ lastCfg?: { id: string; at: number } }
/** Khoảng cách tối đa giữa hai lần sửa config liên tiếp để gộp chung một mục lịch sử. */
export const CONFIG_MERGE_MS = 1000

export const HISTORY_MAX = 50
/** Khoảng cách dọc từ bước nguồn tới bước mới thêm sau một cổng. */
export const ADD_GAP_Y = 140

export function uniqueName(graph: Graph, base: string): string {
  const taken = new Set(graph.steps.map((s) => foldName(s.name)))
  if (!taken.has(foldName(base))) return base
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`
    const name = `${base.slice(0, 60 - suffix.length).trimEnd()}${suffix}`
    if (!taken.has(foldName(name))) return name
  }
}

/** Tên hợp lệ cho một bước (khớp StepZ): không rỗng, ≤ 60, không có `.{}`, không phải tên dành riêng. */
export const validStepName = (n: string): boolean => {
  const t = n.trim()
  return t.length > 0 && t.length <= 60 && /^[^.{}]+$/.test(t) && !RESERVED_STEP_NAMES.some((r) => foldName(r) === foldName(t))
}

/** Thiếu cấu hình theo đúng phép kiểm khi xuất bản (schema và ô bắt buộc trống). */
export const missingConfig = (step: Step): boolean => configIssue(step) !== null

const fixedPorts = (...ks: Array<keyof typeof FIXED_PORTS>) => ks.map((key) => ({ key, label: FIXED_PORTS[key] as string }))
const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/
const rawList = (v: unknown, labelOf: (x: Record<string, unknown>, key: string) => string) =>
  (Array.isArray(v) ? v : []).flatMap((x) => (x && typeof x === 'object' && typeof (x as Record<string, unknown>).key === 'string' && KEY_RE.test((x as { key: string }).key)
    ? [{ key: (x as { key: string }).key, label: labelOf(x as Record<string, unknown>, (x as { key: string }).key) }] : []))
/**
 * Cổng ra của bước ở web. Config đủ thì đúng như `portsOf`; chưa đủ thì dự phòng theo loại bước (đọc nhãn, case, lựa chọn thô)
 * để thẻ vẫn có cổng và vẫn nối được trong lúc cấu hình dở.
 */
export function portsFor(step: Pick<Step, 'kind' | 'config'>): Array<{ key: string; label: string }> {
  const real = portsOf(step)
  if (real.length > 0) return real
  const c = (step.config && typeof step.config === 'object' ? step.config : {}) as Record<string, unknown>
  switch (step.kind) {
    case 'bot.task': case 'table.write': case 'send.message': case 'data.transform': case 'connector.call': return fixedPorts('done', 'error')
    case 'table.read': return fixedPorts('found', 'not_found', 'error')
    case 'logic.if': return fixedPorts('true', 'false')
    case 'logic.switch': return [...rawList(c.cases, (_, k) => k), ...fixedPorts('other')]
    case 'ai.classify': return [...rawList(c.labels, (x, k) => (typeof x.name === 'string' && x.name ? x.name : k)), ...fixedPorts('other', 'unsure')]
    case 'wait.approval': {
      const list = rawList(c.choices, (x, k) => (typeof x.name === 'string' && x.name ? x.name : k))
      return list.length ? list : [{ key: 'approve', label: 'Duyệt' }, { key: 'reject', label: 'Từ chối' }]
    }
    case 'wait.delay': return fixedPorts('next')
    case 'wait.link': return fixedPorts('clicked', 'expired')
    case 'wait.email': return fixedPorts('replied', 'expired')
    case 'flow.call': return fixedPorts('done', 'error')
    case 'flow.each': return fixedPorts('done', 'has_errors', 'error')
    case 'flow.parallel': return [...rawList(c.branches, (x, k) => (typeof x.name === 'string' && x.name ? x.name : k)), ...fixedPorts('error')]
    case 'flow.return': return [] // Trả kết quả không có cổng ra
    default: return fixedPorts('next')
  }
}

const commit = (s: EditorState, graph: Graph, selected = s.selected): EditorState => ({
  graph, past: [...s.past, s.graph].slice(-HISTORY_MAX), future: [], selected: selected.filter((id) => graph.steps.some((x) => x.id === id)),
})

/** Từ `from` đi theo cạnh có tới `target` không (để chặn vòng khi nối from → target, gọi với (target, from)). */
function reaches(g: Graph, start: string, target: string): boolean {
  const seen = new Set<string>()
  const stack = [start]
  while (stack.length) {
    const n = stack.pop()!
    if (n === target) return true
    if (seen.has(n)) continue
    seen.add(n)
    for (const e of g.edges) if (e.from === n) stack.push(e.to)
  }
  return false
}

function connect(g: Graph, from: string, port: string, to: string): Graph | null {
  const a = g.steps.find((x) => x.id === from)
  const b = g.steps.find((x) => x.id === to)
  if (!a || !b || isTriggerKind(b.kind) || from === to) return null
  if (!portsFor(a).some((p) => p.key === port)) return null
  if (reaches(g, to, from)) return null
  const edges = g.edges.filter((e) => !(e.from === from && e.port === port))
  return { ...g, edges: [...edges, { from, port, to }] }
}

/** Nối from.port → to được không (đúng cổng, không vào kích hoạt, không vòng). Dùng cho isValidConnection của canvas. */
export const canConnect = (g: Graph, from: string, port: string, to: string): boolean => connect(g, from, port, to) !== null

const addStep = (g: Graph, kind: StepKind, pos: Pos): Step => ({ id: newStepId(), kind, name: uniqueName(g, CATALOG[kind].name), config: CATALOG[kind].config(), pos })

const joinTarget = (s: Step): string | undefined => {
  const pid = s.kind === 'flow.join' && s.config && typeof s.config === 'object' ? (s.config as { parallelId?: unknown }).parallelId : undefined
  return typeof pid === 'string' && pid ? pid : undefined
}
/** Bước Gộp tự thêm cho một bước Song song: đặt dưới các nhánh, gắn bằng `parallelId`. Cổng nhánh để hở (đồ ảo coi như đi thẳng tới Gộp). */
const joinFor = (g: Graph, p: Step): Step => ({ ...addStep(g, 'flow.join', { x: p.pos.x, y: p.pos.y + 2 * ADD_GAP_Y }), config: { parallelId: p.id } })
/** Song song chưa có Gộp nào gắn vào (Gộp thêm riêng tự gắn với bước đầu tiên như vậy). */
const orphanParallel = (g: Graph): string => {
  const joined = new Set(g.steps.flatMap((s) => { const t = joinTarget(s); return t ? [t] : [] }))
  return g.steps.find((s) => s.kind === 'flow.parallel' && !joined.has(s.id))?.id ?? ''
}

/** Các bước thật sự được dán: bỏ kích hoạt và Gộp đi một mình; `lonely` là Song song không kèm Gộp (sẽ có Gộp mới). */
function pasteParts(steps: Step[]): { src: Step[]; lonely: Step[] } {
  // Gộp chỉ đi cùng Song song của nó: dán Gộp một mình (Song song không được chép) thì bỏ Gộp, kẻo có Gộp không gắn với đâu.
  const picked = new Set(steps.map((x) => x.id))
  const src = steps.filter((x) => !isTriggerKind(x.kind) && !(x.kind === 'flow.join' && !picked.has(joinTarget(x) ?? '')))
  // Song song được dán mà không kèm Gộp của nó thì có Gộp mới (như khi thêm từ bảng chọn).
  const joinedSrc = new Set(src.flatMap((x) => { const t = joinTarget(x); return t ? [t] : [] }))
  return { src, lonely: src.filter((x) => x.kind === 'flow.parallel' && !joinedSrc.has(x.id)) }
}
/** Số bước một lần dán thêm vào đồ (để báo trần bước trước khi dán). */
export function pasteSize(steps: Step[]): number {
  const { src, lonely } = pasteParts(steps)
  return src.length + lonely.length
}

function pasteInto(g: Graph, steps: Step[], edges: Edge[], at: Pos): { graph: Graph; ids: string[] } | null {
  const { src, lonely } = pasteParts(steps)
  if (src.length === 0 || g.steps.length + src.length + lonely.length > WORKFLOW_LIMITS.steps) return null
  const minX = Math.min(...src.map((x) => x.pos.x))
  const minY = Math.min(...src.map((x) => x.pos.y))
  const idMap = new Map(src.map((x) => [x.id, newStepId()]))
  // Tên cũ → mã mới để biến giữa các bước được dán trỏ đúng bản mới, rồi đặt tên mới và đổi về dạng tên.
  const fresh: Step[] = src.map((x) => {
    const c = structuredClone(x)
    // Gộp trỏ Song song bằng mã bước: trỏ bản mới (Gộp dán một mình đã bị bỏ ở trên).
    if (c.kind === 'flow.join' && c.config && typeof c.config === 'object') (c.config as { parallelId: string }).parallelId = idMap.get(joinTarget(x) ?? '') ?? ''
    return { ...c, id: idMap.get(x.id)!, pos: { x: at.x + x.pos.x - minX, y: at.y + x.pos.y - minY } }
  })
  for (const p of lonely) {
    const np = fresh.find((x) => x.id === idMap.get(p.id))!
    fresh.push({ id: newStepId(), kind: 'flow.join', name: CATALOG['flow.join'].name, config: { parallelId: np.id }, pos: { x: np.pos.x, y: np.pos.y + 2 * ADD_GAP_Y } })
  }
  const idForm = graphNamesToIds({ steps: fresh, edges: [] })
  const taken: Graph = { steps: [...g.steps], edges: [] }
  const named = idForm.steps.map((x) => {
    const name = uniqueName(taken, x.name)
    const s = { ...x, name }
    taken.steps.push(s)
    return s
  })
  const renamed = graphIdsToNames({ steps: named, edges: [] }).steps
  const newEdges = edges.filter((e) => idMap.has(e.from) && idMap.has(e.to)).map((e) => ({ from: idMap.get(e.from)!, port: e.port, to: idMap.get(e.to)! }))
  return { graph: { steps: [...g.steps, ...renamed], edges: [...g.edges, ...newEdges] }, ids: renamed.map((x) => x.id) }
}

export function reduce(s: EditorState, a: Action | { t: 'undo' } | { t: 'redo' } | { t: 'select'; ids: string[] }): EditorState {
  const g = s.graph
  switch (a.t) {
    case 'select': {
      const ids = a.ids.filter((id) => g.steps.some((x) => x.id === id))
      return ids.length === s.selected.length && ids.every((id, i) => id === s.selected[i]) ? s : { ...s, selected: ids }
    }
    case 'undo': {
      const prev = s.past.at(-1)
      return prev ? { graph: prev, past: s.past.slice(0, -1), future: [g, ...s.future], selected: s.selected.filter((id) => prev.steps.some((x) => x.id === id)) } : s
    }
    case 'redo': {
      const next = s.future[0]
      return next ? { graph: next, past: [...s.past, g].slice(-HISTORY_MAX), future: s.future.slice(1), selected: s.selected.filter((id) => next.steps.some((x) => x.id === id)) } : s
    }
    case 'add': {
      if (isTriggerKind(a.kind) || g.steps.length >= WORKFLOW_LIMITS.steps) return s
      const from = a.from ? g.steps.find((x) => x.id === a.from!.stepId) : undefined
      if (a.from && !from) return s
      const base = addStep(g, a.kind, from ? { x: from.pos.x, y: from.pos.y + ADD_GAP_Y } : a.pos)
      const step = a.kind === 'flow.join' ? { ...base, config: { parallelId: orphanParallel(g) } } : base
      let next: Graph = { ...g, steps: [...g.steps, step] }
      // Thêm Song song thì thêm luôn Gộp của nó trong cùng một mục lịch sử (một lần hoàn tác bỏ cả hai).
      if (a.kind === 'flow.parallel') {
        if (next.steps.length >= WORKFLOW_LIMITS.steps) return s
        next = { ...next, steps: [...next.steps, joinFor(next, step)] }
      }
      if (a.from) {
        const c = connect(next, a.from.stepId, a.from.port, step.id)
        if (!c) return s
        next = c
      }
      return commit(s, next, [step.id])
    }
    case 'move': {
      if (a.ids.length === 0 || (a.dx === 0 && a.dy === 0)) return s
      const ids = new Set(a.ids)
      return commit(s, { ...g, steps: g.steps.map((x) => (ids.has(x.id) ? { ...x, pos: { x: x.pos.x + a.dx, y: x.pos.y + a.dy } } : x)) })
    }
    case 'connect': {
      const next = connect(g, a.from, a.port, a.to)
      if (!next) return s
      const same = g.edges.length === next.edges.length && g.edges.some((e) => e.from === a.from && e.port === a.port && e.to === a.to)
      return same ? s : commit(s, next)
    }
    case 'disconnect': {
      const edges = g.edges.filter((e) => !(e.from === a.from && e.port === a.port))
      return edges.length === g.edges.length ? s : commit(s, { ...g, edges })
    }
    case 'remove': {
      const ids = new Set(a.ids.filter((id) => { const x = g.steps.find((y) => y.id === id); return x && !isTriggerKind(x.kind) }))
      if (ids.size === 0) return s
      // Xoá Song song thì bỏ cả Gộp của nó (Gộp không gắn với đâu là đồ sai).
      for (const x of g.steps) { const t = joinTarget(x); if (t && ids.has(t)) ids.add(x.id) }
      return commit(s, { steps: g.steps.filter((x) => !ids.has(x.id)), edges: g.edges.filter((e) => !ids.has(e.from) && !ids.has(e.to)) })
    }
    case 'retry': {
      const cur = g.steps.find((x) => x.id === a.id)
      if (!cur || (cur.retry !== false) === a.on) return s
      return commit(s, { ...g, steps: g.steps.map((x) => { if (x.id !== a.id) return x; const { retry: _r, ...rest } = x; return a.on ? rest : { ...rest, retry: false } }) })
    }
    case 'rename': {
      const cur = g.steps.find((x) => x.id === a.id)
      const name = a.name.trim()
      if (!cur || name === cur.name || !validStepName(name)) return s
      if (g.steps.some((x) => x.id !== a.id && foldName(x.name) === foldName(name))) return s
      // Biến {{Tên cũ.x}} ở các bước khác đi theo tên mới: đổi qua dạng mã rồi về dạng tên.
      const ided = graphNamesToIds(g)
      const renamed = { ...ided, steps: ided.steps.map((x) => (x.id === a.id ? { ...x, name } : x)) }
      return commit(s, graphIdsToNames(renamed))
    }
    case 'config': {
      if (!g.steps.some((x) => x.id === a.id)) return s
      const steps = g.steps.map((x) => (x.id === a.id ? { ...x, config: a.config } : x))
      // Bộ cổng đã xác định (config đủ schema): cạnh ra từ cổng không còn thì bỏ. Config dở thì giữ nguyên cạnh.
      const updated = steps.find((x) => x.id === a.id)!
      const ports = portsOf(updated)
      const edges = ports.length ? g.edges.filter((e) => e.from !== a.id || ports.some((p) => p.key === e.port)) : g.edges
      const next = { steps, edges }
      if (a.at == null) return commit(s, next)
      const merge = s.lastCfg?.id === a.id && a.at - s.lastCfg.at <= CONFIG_MERGE_MS && a.at >= s.lastCfg.at && s.past.length > 0
      const base = merge ? { ...s, graph: next, future: [], selected: s.selected.filter((id) => next.steps.some((x) => x.id === id)) } : commit(s, next)
      return { ...base, lastCfg: { id: a.id, at: a.at } }
    }
    case 'cfgBreak': return s.lastCfg ? { graph: s.graph, past: s.past, future: s.future, selected: s.selected } : s
    case 'paste': {
      const r = pasteInto(g, a.steps, a.edges, a.at)
      return r ? commit(s, r.graph, r.ids) : s
    }
    case 'replaceTrigger': {
      if (!isTriggerKind(a.kind)) return s
      const cur = g.steps.find((x) => isTriggerKind(x.kind))
      if (!cur) return commit(s, { ...g, steps: [...g.steps, addStep(g, a.kind, { x: 0, y: 0 })] })
      if (cur.kind === a.kind) return s
      const name = cur.name === CATALOG[cur.kind].name ? uniqueName({ ...g, steps: g.steps.filter((x) => x.id !== cur.id) }, CATALOG[a.kind].name) : cur.name
      // Đổi tên qua dạng mã như `rename` để biến trỏ tới bước kích hoạt đi theo tên mới.
      const ided = graphNamesToIds(g)
      const swapped = { ...ided, steps: ided.steps.map((x) => (x.id === cur.id ? { ...x, kind: a.kind, name, config: CATALOG[a.kind].config() } : x)) }
      return commit(s, graphIdsToNames(swapped))
    }
    case 'layout': {
      return commit(s, { ...g, steps: g.steps.map((x) => (a.pos[x.id] ? { ...x, pos: a.pos[x.id]! } : x)) })
    }
    case 'pickTable': {
      const st = g.steps.find((x) => x.id === a.id)
      const tid = st && st.config && typeof st.config === 'object' ? (st.config as { tableId?: unknown }).tableId : undefined
      if (!st || tid !== '') return s
      return commit(s, applyTablePick(g, a.id, a.table).graph)
    }
    case 'convertCols': {
      const r = convertColumnVars(g, a.id, a.columns)
      return r.changed ? commit(s, r.graph) : s
    }
    case 'load': return a.keepHistory ? commit(s, a.graph) : { graph: a.graph, past: [], future: [], selected: [] }
  }
}

// ---------- Dòng tóm tắt ----------

/** `workflows`: tên workflow trong space theo mã (bước Gọi/Lặp); `pinned`: phiên bản con đang ghim theo mã bước (bản đã xuất bản). */
export interface SummaryCtx { bots: Map<string, string>; tables: Map<string, string>; workflows?: ReadonlyMap<string, string>; pinned?: ReadonlyMap<string, number> }
const plural = (n: number, unit: string) => `${n} ${unit}`
const clip = (t: string, n = 40) => { const x = t.replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x }
function waitFor(minutes: number): string {
  if (minutes % 1440 === 0) return `Chờ ${plural(minutes / 1440, 'ngày')}`
  if (minutes % 60 === 0) return `Chờ ${plural(minutes / 60, 'giờ')}`
  return `Chờ ${plural(minutes, 'phút')}`
}

export function summaryOf(step: Step, ctx: SummaryCtx): string {
  const r = STEP_CONFIG[step.kind].safeParse(step.config)
  if (!r.success) return 'Chưa cấu hình'
  const c = r.data as any
  const botName = (id: string) => (id ? (ctx.bots.get(id) ?? 'Bot không còn') : 'Chưa chọn bot')
  const tableName = (id: string) => (id ? (ctx.tables.get(id) ?? 'Bảng không còn') : 'Chưa chọn bảng')
  // Chưa có danh sách workflow (canvas chỉ đọc) thì ghi chung chung; có rồi mà không thấy mã thì con không còn.
  const childName = (wid: string) => (ctx.workflows ? clip(ctx.workflows.get(wid) ?? 'Workflow không còn', 32) : 'workflow con')
  const ver = () => { const v = ctx.pinned?.get(step.id); return v ? ` v${v}` : '' }
  switch (step.kind) {
    case 'trigger.manual': return c.fields.length ? `Chạy tay · ${plural(c.fields.length, 'trường nhập')}` : 'Chạy tay'
    case 'trigger.schedule': return ({ hour: 'Mỗi giờ', day: `Mỗi ngày${c.schedule.at ? ` lúc ${c.schedule.at}` : ''}`, weekday: 'Các ngày trong tuần', week: 'Mỗi tuần', month: 'Mỗi tháng', minutes: `Mỗi ${c.schedule.minutes ?? '?'} phút`, cron: 'Theo biểu thức cron' } as Record<string, string>)[c.schedule.every as string] ?? 'Theo lịch'
    case 'trigger.webhook': return 'Nhận lời gọi từ ngoài'
    case 'trigger.table_row': return `${c.on === 'updated' ? `Sửa dòng${c.watch.length ? ` (${plural(c.watch.length, 'cột')})` : ''}` : c.on === 'both' ? 'Dòng mới hoặc sửa' : 'Dòng mới'} · ${tableName(c.tableId)}`
    case 'trigger.channel': return c.channelId ? 'Tin mới trong kênh' : 'Chưa chọn kênh'
    case 'trigger.form': return clip(c.title)
    case 'bot.task': return c.fields.length ? `${botName(c.botId)} · ${plural(c.fields.length, 'trường kết quả')}` : botName(c.botId)
    case 'ai.classify': return plural(c.labels.length, 'nhãn')
    case 'logic.if': return `${plural(c.conditions.length, 'điều kiện')} · ${c.mode === 'all' ? 'tất cả' : 'một trong'}`
    case 'logic.switch': return `${clip(c.value) || 'Chưa có giá trị'} · ${plural(c.cases.length, 'nhánh')}`
    case 'wait.approval': return `${plural(c.approvers.length, 'người duyệt')} · tối đa ${plural(c.hours, 'giờ')}`
    case 'wait.delay': return c.mode === 'for' ? waitFor(c.minutes) : `Chờ đến ${clip(c.at) || '…'}`
    case 'wait.link': return `Chờ tối đa ${plural(c.hours, 'giờ')}`
    case 'wait.email': return `Gửi tới ${clip(c.to) || '…'}`
    case 'table.write': return `${({ add: 'Thêm dòng', update_by_id: 'Sửa dòng theo mã', update_by_match: 'Sửa dòng khớp' } as Record<string, string>)[c.mode as string]} · ${tableName(c.tableId)}`
    case 'send.message': return ({ member: `Tin cho ${plural(c.userIds?.length ?? 0, 'thành viên')}`, channel: 'Tin vào kênh', reply: 'Trả lời người đã nhắn', email: `Email tới ${clip(c.address ?? '') || '…'}` } as Record<string, string>)[c.to as string] ?? 'Gửi tin'
    case 'table.read': return `Đọc tối đa ${plural(c.limit, 'dòng')} · ${tableName(c.tableId)}`
    case 'data.transform': return plural(c.fields.length, 'trường tính')
    case 'connector.call': return c.op ? `${c.opKind === 'read' ? 'Đọc' : 'Ghi'} · ${clip(c.op)}` : 'Chưa chọn thao tác'
    case 'trigger.call': return c.fields.length ? `Được gọi · ${plural(c.fields.length, 'trường nhập')}` : 'Được gọi'
    case 'flow.call': return c.workflowId ? `Gọi · ${childName(c.workflowId)}${ver()}` : 'Chưa chọn workflow'
    case 'flow.each': return c.workflowId ? `Lặp · ${childName(c.workflowId)}${ver()}` : 'Chưa chọn workflow'
    case 'flow.parallel': return plural(c.branches.length, 'nhánh')
    case 'flow.join': return 'Đợi các nhánh xong'
    case 'flow.return': return c.fields.length ? plural(c.fields.length, 'trường kết quả') : 'Không trả trường nào'
    case 'trigger.email': {
      const conds = [c.from.trim() && `Từ ${clip(c.from.trim(), 24)}`, c.subject.trim() && `Tiêu đề có "${clip(c.subject.trim(), 24)}"`, c.label.trim() && `Nhãn ${clip(c.label.trim(), 24)}`].filter(Boolean)
      return conds.length ? conds.join(' · ') : 'Chưa có điều kiện'
    }
  }
}
