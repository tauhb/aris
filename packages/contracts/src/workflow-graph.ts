// NC25: phân tích đồ workflow: vùng nhánh (Song song/Gộp), đồ ảo và tập "luôn đứng trước".
// workflows.ts import và export lại các hàm ở đây; ở chiều ngược lại tệp này import `portsOf`/`portsKnown` (giá trị) chỉ để GỌI
// bên trong hàm, không dùng lúc nạp module, nên vòng ESM này vô hại.
import { portsKnown, portsOf, type Edge, type Graph, type GraphIssue, type Step } from './workflows.ts'

export interface Region { parallelId: string; joinId: string | null; branches: Array<{ key: string; entry: string | null; steps: Set<string> }> }

const isTrigger = (k: string): boolean => k.startsWith('trigger.')
const objs = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [])
const keysOf = (v: unknown): string[] => objs(v).map((x) => x.key).filter((k): k is string => typeof k === 'string')

/** Mã các cổng ra của bước: đúng `portsOf` (kể cả mặc định như Chờ duyệt không ghi lựa chọn). Chỉ khi config chưa parse được (editor đang dở) mới đọc lỏng. */
export function portKeysOf(step: Pick<Step, 'kind' | 'config'>): string[] {
  return portsKnown(step) ? portsOf(step).map((p) => p.key) : looseKeysOf(step)
}

function looseKeysOf(step: Pick<Step, 'kind' | 'config'>): string[] {
  const c = (step.config && typeof step.config === 'object' ? step.config : {}) as Record<string, unknown>
  switch (step.kind) {
    case 'bot.task': case 'table.write': case 'send.message': case 'data.transform': case 'connector.call': case 'flow.call': return ['done', 'error']
    case 'table.read': return ['found', 'not_found', 'error']
    case 'logic.if': return ['true', 'false']
    case 'logic.switch': return [...keysOf(c.cases), 'other']
    case 'ai.classify': return [...keysOf(c.labels), 'other', 'unsure']
    case 'wait.approval': return keysOf(c.choices).length ? keysOf(c.choices) : ['approve', 'reject']
    case 'wait.link': return ['clicked', 'expired']
    case 'wait.email': return ['replied', 'expired']
    case 'flow.each': return ['done', 'has_errors', 'error']
    case 'flow.parallel': return [...keysOf(c.branches), 'error']
    case 'flow.return': return []
    default: return ['next'] // wait.delay, flow.join, trigger.*
  }
}

const branchKeysOf = (p: Step): string[] => keysOf((p.config as { branches?: unknown } | null)?.branches)

function validEdges(g: Graph): Edge[] {
  const ids = new Set(g.steps.map((s) => s.id))
  return g.edges.filter((e) => ids.has(e.from) && ids.has(e.to))
}

/** Duyệt tới được qua cạnh `out`, không đi vào bước chặn (`stop`), không thêm bước chặn vào kết quả. */
function walkFrom(out: Map<string, Edge[]>, roots: string[], stop: (id: string) => boolean): Set<string> {
  const seen = new Set<string>()
  const stack = roots.filter((r) => !stop(r))
  for (const r of stack) seen.add(r)
  while (stack.length) {
    const n = stack.pop()!
    for (const e of out.get(n) ?? []) if (!seen.has(e.to) && !stop(e.to)) { seen.add(e.to); stack.push(e.to) }
  }
  return seen
}

export function regionsOf(g: Graph): { regions: Region[]; issues: GraphIssue[] } {
  const issues: GraphIssue[] = []
  const seenIssue = new Set<string>()
  const add = (stepId: string | null, message: string) => {
    const k = `${stepId}\u0000${message}`
    if (!seenIssue.has(k)) { seenIssue.add(k); issues.push({ code: 'BRANCH_INVALID', stepId, message }) }
  }
  const byId = new Map(g.steps.map((s) => [s.id, s]))
  const edges = validEdges(g)
  const out = new Map<string, Edge[]>()
  for (const e of edges) out.set(e.from, [...(out.get(e.from) ?? []), e])
  const nameOf = (id: string) => byId.get(id)?.name ?? id

  // Gộp nào gắn với Song song nào.
  const joinsOf = new Map<string, Step[]>()
  for (const j of g.steps) {
    if (j.kind !== 'flow.join') continue
    const pid = (j.config as { parallelId?: unknown } | null)?.parallelId
    const p = typeof pid === 'string' ? byId.get(pid) : undefined
    if (!p || p.kind !== 'flow.parallel') { add(j.id, `Bước Gộp '${j.name}' không gắn với bước Song song nào`); continue }
    joinsOf.set(p.id, [...(joinsOf.get(p.id) ?? []), j])
  }

  const regions: Region[] = []
  for (const p of g.steps) {
    if (p.kind !== 'flow.parallel') continue
    const js = joinsOf.get(p.id) ?? []
    const keys = branchKeysOf(p)
    if (js.length > 1) for (const j of js) add(j.id, `Bước Song song '${p.name}' có hơn một bước Gộp, chỉ được một`)
    const join = js[0] ?? null
    const joinId = join?.id ?? null
    const isJoin = (id: string) => byId.get(id)?.kind === 'flow.join'
    const branches: Region['branches'] = []
    for (const key of keys) {
      const entryEdge = (out.get(p.id) ?? []).find((e) => e.port === key)
      const entry = entryEdge && entryEdge.to !== joinId ? entryEdge.to : null
      // Dừng trước mọi Gộp (Gộp của vùng này là đích; Gộp khác là sai và bị báo ở dưới).
      const steps = entry ? walkFrom(out, [entry], (id) => id === p.id || isJoin(id)) : new Set<string>()
      branches.push({ key, entry, steps })
    }
    regions.push({ parallelId: p.id, joinId, branches })

    const all = new Map<string, string>() // bước -> mã nhánh đầu tiên chứa nó
    for (const b of branches) {
      for (const s of b.steps) {
        const prev = all.get(s)
        if (prev !== undefined && prev !== b.key) add(s, `Bước '${nameOf(s)}' thuộc cả hai nhánh '${prev}' và '${b.key}' của '${p.name}'`)
        else all.set(s, b.key)
        const st = byId.get(s)!
        if (st.kind === 'flow.parallel') add(s, `Bước Song song '${st.name}' nằm trong một nhánh của '${p.name}': không lồng Song song`)
        if (st.kind === 'flow.return') add(s, `Bước '${st.name}' (Trả kết quả) không được đặt trong nhánh Song song`)
      }
      // gặp Gộp khác (không phải của vùng này)
      for (const s of [...b.steps, p.id]) for (const e of out.get(s) ?? []) {
        if (s === p.id && e.port !== b.key) continue
        if (isJoin(e.to) && e.to !== joinId && (s !== p.id)) add(e.to, `Nhánh '${b.key}' của '${p.name}' nối tới Gộp '${nameOf(e.to)}' không phải của nó`)
      }
    }
    // Cạnh từ ngoài vào giữa nhánh, và cạnh vào Gộp từ ngoài vùng.
    for (const e of edges) {
      const owner = branches.find((b) => b.steps.has(e.to))
      if (owner) {
        const okInside = owner.steps.has(e.from) || (e.from === p.id && e.port === owner.key && e.to === owner.entry)
        if (!okInside) add(e.to, `Có đường nối từ '${nameOf(e.from)}' vào giữa nhánh '${owner.key}' của '${p.name}'`)
      }
      if (joinId && e.to === joinId) {
        const fromBranch = branches.some((b) => b.steps.has(e.from))
        const fromPort = e.from === p.id && keys.includes(e.port)
        if (!fromBranch && !fromPort) add(joinId, `Gộp '${nameOf(joinId)}' nhận đường nối từ '${nameOf(e.from)}' nằm ngoài vùng của '${p.name}'`)
      }
    }
    // Cạnh ra ngoài không qua Gộp: nhánh chạm bước ở phía sau Gộp.
    if (joinId) {
      const after = walkFrom(out, [joinId], () => false)
      after.delete(joinId)
      for (const b of branches) for (const s of b.steps) if (after.has(s)) add(s, `Nhánh '${b.key}' của '${p.name}' đi ra ngoài vùng mà không qua Gộp`)
      // Gộp phải tới được từ Song song.
      const reaches = (b: Region['branches'][number]): boolean => b.entry === null
        || [...b.steps].some((s) => (out.get(s) ?? []).some((e) => e.to === joinId)
          || portKeysOf(byId.get(s)!).some((k) => k !== 'error' && !(out.get(s) ?? []).some((e) => e.port === k)))
      if (!branches.some(reaches)) add(joinId, `Gộp '${nameOf(joinId)}' không có nhánh nào của '${p.name}' đi tới được`)
    }
  }
  return { regions, issues }
}

export function regionOf(g: Graph, stepId: string): { region: Region; branchKey: string } | null {
  for (const region of regionsOf(g).regions) {
    for (const b of region.branches) if (b.steps.has(stepId)) return { region, branchKey: b.key }
  }
  return null
}

/** Cạnh thật cộng cạnh ảo: trong nhánh có Gộp, cổng không nối (trừ `error`) đi thẳng tới Gộp. */
function virtualGraph(g: Graph): { edges: Edge[]; regions: Region[] } {
  const regions = regionsOf(g).regions
  const edges = validEdges(g)
  const outReal = new Map<string, Edge[]>()
  for (const e of edges) outReal.set(e.from, [...(outReal.get(e.from) ?? []), e])
  const wired = new Set(edges.map((e) => `${e.from}\u0000${e.port}`))
  const byId = new Map(g.steps.map((s) => [s.id, s]))
  const extra: Edge[] = []
  for (const r of regions) {
    if (!r.joinId) continue
    // Bước nằm sau Gộp (nhánh đi ra ngoài, đã báo BRANCH_INVALID) không có cạnh ảo, kẻo sinh vòng giả Gộp -> bước -> Gộp.
    const after = walkFrom(outReal, [r.joinId], () => false)
    for (const b of r.branches) {
      if (b.entry === null && !wired.has(`${r.parallelId}\u0000${b.key}`)) extra.push({ from: r.parallelId, port: b.key, to: r.joinId })
      for (const s of b.steps) if (!after.has(s)) for (const k of portKeysOf(byId.get(s)!)) if (k !== 'error' && !wired.has(`${s}\u0000${k}`)) extra.push({ from: s, port: k, to: r.joinId })
    }
  }
  return { edges: [...edges, ...extra], regions }
}

/** Cạnh thật cộng cạnh ảo của đồ (một nguồn duy nhất cho mọi phép tính đường đi). */
export const virtualEdgesOf = (g: Graph): Edge[] => virtualGraph(g).edges

export const reachableFrom = (g: Graph, roots: string[]): Set<string> => {
  const out = new Map<string, Edge[]>()
  for (const e of virtualGraph(g).edges) out.set(e.from, [...(out.get(e.from) ?? []), e])
  const ids = new Set(g.steps.map((s) => s.id))
  const seen = new Set(roots)
  const queue = [...roots]
  while (queue.length) {
    const n = queue.pop()!
    for (const e of out.get(n) ?? []) if (!seen.has(e.to) && ids.has(e.to)) { seen.add(e.to); queue.push(e.to) }
  }
  return seen
}

/** Thứ tự topo của các bước tới được từ kích hoạt (trên đồ ảo); `cyclic` = còn bước kẹt trong vòng. */
export function topoReachable(g: Graph): { order: string[]; parents: Map<string, string[]>; cyclic: boolean; regions: Region[] } {
  const { edges, regions } = virtualGraph(g)
  const roots = g.steps.filter((s) => isTrigger(s.kind)).map((s) => s.id)
  const out = new Map<string, Edge[]>()
  for (const e of edges) out.set(e.from, [...(out.get(e.from) ?? []), e])
  const reach = new Set(roots)
  const stack = [...roots]
  while (stack.length) for (const e of out.get(stack.pop()!) ?? []) if (!reach.has(e.to)) { reach.add(e.to); stack.push(e.to) }
  const parents = new Map<string, string[]>()
  for (const id of reach) parents.set(id, [])
  for (const e of edges) if (reach.has(e.from) && reach.has(e.to) && !parents.get(e.to)!.includes(e.from)) parents.get(e.to)!.push(e.from)
  const indeg = new Map([...parents].map(([k, v]) => [k, v.length]))
  const order: string[] = []
  const queue = [...indeg].filter(([, d]) => d === 0).map(([k]) => k)
  while (queue.length) {
    const n = queue.shift()!
    order.push(n)
    for (const [c, ps] of parents) if (ps.includes(n)) { indeg.set(c, indeg.get(c)! - 1); if (indeg.get(c) === 0) queue.push(c) }
  }
  return { order, parents, cyclic: order.length < reach.size, regions }
}

export function dominators(g: Graph): Map<string, Set<string>> {
  const { order, parents, regions } = topoReachable(g)
  const joinRegion = new Map(regions.filter((r) => r.joinId).map((r) => [r.joinId!, r]))
  const dom = new Map<string, Set<string>>()
  const upto = (p: string) => new Set([...dom.get(p)!, p])
  for (const n of order) {
    const ps = parents.get(n)!.filter((p) => dom.has(p))
    if (ps.length === 0) { dom.set(n, new Set()); continue }
    const region = joinRegion.get(n)
    if (region && dom.has(region.parallelId)) {
      // Gộp cần mọi nhánh: dom(Song song) + Song song + hợp, theo từng nhánh, của giao các đường trong nhánh đó.
      const acc = upto(region.parallelId)
      for (const b of region.branches) {
        const preds = ps.filter((q) => b.steps.has(q) || (b.entry === null && q === region.parallelId))
        let cur: Set<string> | undefined
        for (const q of preds) { const u = upto(q); cur = cur ? new Set([...cur].filter((x) => u.has(x))) : u }
        for (const x of cur ?? []) acc.add(x)
      }
      dom.set(n, acc)
      continue
    }
    let acc: Set<string> | undefined
    for (const p of ps) {
      const cur = upto(p)
      acc = acc ? new Set([...acc].filter((x) => cur.has(x))) : cur
    }
    dom.set(n, acc ?? new Set())
  }
  return dom
}

/**
 * Tập bước luôn đứng trước `stepId` (nằm trên mọi đường từ kích hoạt tới nó), không gồm chính nó.
 * Tính trên đồ ảo (cổng không nối trong nhánh đi tới Gộp); Gộp cần tất cả nhánh, bước trong nhánh không thấy nhánh khác.
 * Chỉ xét bước tới được từ kích hoạt. Trên đồ có vòng, bước trong hoặc sau vòng trả tập rỗng (như bước không tồn tại);
 * validateGraph không gọi hàm này khi đã có HAS_CYCLE.
 */
export function alwaysBefore(g: Graph, stepId: string): Set<string> {
  return dominators(g).get(stepId) ?? new Set()
}
