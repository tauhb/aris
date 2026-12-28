// NC25: tham chiếu giữa các workflow (bản con ghim, nơi gọi). Đọc DB, không ghi.
import { eq, inArray, sql } from 'drizzle-orm'
import { CHAIN_LIMITS } from '@aris/contracts/workflow-chain'
import { batchCardOf, childGated, exposedWrites, grantPlan, isExternalKind, reachableFrom, triggerOf, type Graph, type GraphIssue, type Step } from '@aris/contracts/workflows'
import { workflow, workflowVersion } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { parseCallers } from './callers.ts'
import { writesOf, type WriteOf } from './consent.ts'

const MAX_VISITS = 1000 // chặn cây workflow con quá lớn làm treo lúc xuất bản
type Callee = Step & { kind: 'flow.call' | 'flow.each' }
const isCall = (s: Step): s is Callee => s.kind === 'flow.call' || s.kind === 'flow.each'
const calleeId = (s: Step): string | null => { const id = (s.config as { workflowId?: unknown } | null)?.workflowId; return typeof id === 'string' && id ? id : null }
const inputsOf = (s: Step): Record<string, unknown> => ((s.config as { inputs?: unknown } | null)?.inputs ?? {}) as Record<string, unknown>
const blank = (v: unknown) => v == null || (typeof v === 'string' && v.trim() === '')

/**
 * Ghim bản con lúc xuất bản: mỗi bước Gọi/Lặp có `workflowId` được kiểm và ghim vào bản hiện hành của con.
 * Con phải: cùng space, đang bật, chưa lưu trữ, đã xuất bản, kích hoạt Được gọi, đủ trường bắt buộc trong `inputs`; cây con (theo `children` của bản ghim)
 * không có vòng (kể cả về workflow đang xuất bản nếu có `workflowId`), sâu tối đa 5, và thân Lặp không chứa Lặp ở tầng nào. Sai thì `CHILD_INVALID` kèm bước.
 * Chưa kiểm MISSING_APPROVAL (tính ở nơi gọi) và nơi được gọi (25b).
 */
export async function pinnedChildren(tx: Tx, p: { spaceId: string; graph: Graph; workflowId?: string }): Promise<{ children: Record<string, string>; issues: GraphIssue[] }> {
  const children: Record<string, string> = {}
  const issues: GraphIssue[] = []
  const versions = new Map<string, { workflowId: string; graph: Graph; children: Record<string, string> | null } | null>()
  const loadVersion = async (id: string) => {
    if (!versions.has(id)) {
      const [v] = await tx.select({ workflowId: workflowVersion.workflowId, version: workflowVersion.version, graph: workflowVersion.graph, children: workflowVersion.children }).from(workflowVersion).where(eq(workflowVersion.id, id))
      versions.set(id, v ?? null)
    }
    return versions.get(id) ?? null
  }
  const names = async (ids: string[]) => {
    const rows = ids.length ? await tx.select({ id: workflow.id, name: workflow.name }).from(workflow).where(inArray(workflow.id, ids)) : []
    const m = new Map(rows.map((r) => [r.id, r.name]))
    return ids.map((i) => m.get(i) ?? i)
  }
  let visits = 0
  /** Lỗi của cây con từ `versionId` (đã qua kiểm cấp 1), hoặc null. `path`: các workflow từ gốc đến cha của bản này (chỉ để bắt vòng); `level`: số tầng con tính từ workflow đang xuất bản (con trực tiếp là 1), khớp `chainBlock`. */
  const descend = async (versionId: string, path: string[], level: number, inEach: boolean): Promise<string | null> => {
    if (++visits > MAX_VISITS) return 'Chuỗi workflow con quá lớn để kiểm tra'
    const v = await loadVersion(versionId)
    if (!v) return 'Một bản con đã ghim không còn'
    if (path.includes(v.workflowId)) return `Vòng gọi: ${(await names([...path.slice(path.indexOf(v.workflowId)), v.workflowId])).join(' → ')}`
    if (level > CHAIN_LIMITS.depth) return `Chuỗi workflow con sâu quá ${CHAIN_LIMITS.depth} tầng`
    if (inEach && v.graph.steps.some((s) => s.kind === 'flow.each')) return `Thân Lặp không được chứa bước Lặp (workflow '${(await names([v.workflowId]))[0]}')`
    for (const s of v.graph.steps) {
      if (!isCall(s) || !calleeId(s)) continue
      const next = v.children?.[s.id]
      // Bản con xuất bản trước khi có ghim (hoặc ghim hỏng): không biết nó chạy bản nào của con của nó.
      if (!next) return `workflow '${(await names([v.workflowId]))[0]}' cần xuất bản lại để ghim workflow con của nó`
      const err = await descend(next, [...path, v.workflowId], level + 1, inEach || s.kind === 'flow.each')
      if (err) return err
    }
    return null
  }

  for (const s of p.graph.steps) {
    if (!isCall(s)) continue
    const wid = calleeId(s)
    if (!wid) continue
    const q = `Bước '${s.name}'`
    const bad = (m: string) => { issues.push({ code: 'CHILD_INVALID', stepId: s.id, message: `${q} ${m}` }) }
    const [w] = await tx.select().from(workflow).where(eq(workflow.id, wid))
    if (!w) { bad('gọi workflow không tìm thấy hoặc không còn'); continue }
    if (w.spaceId !== p.spaceId) { bad('gọi workflow ở space khác, chỉ gọi được workflow cùng space'); continue }
    if (w.archivedAt) { bad(`gọi workflow '${w.name}' đã lưu trữ`); continue }
    if (w.status !== 'on') { bad(`gọi workflow '${w.name}' đang tắt, cần bật trước`); continue }
    if (!parseCallers(w.callers).workflows) { bad(`gọi workflow '${w.name}' đang không cho workflow khác gọi`); continue }
    if (!w.currentVersionId) { bad(`gọi workflow '${w.name}' chưa xuất bản`); continue }
    const v = await loadVersion(w.currentVersionId)
    const trig = v ? triggerOf(v.graph) : null
    if (!v || trig?.kind !== 'trigger.call') { bad(`gọi workflow '${w.name}' không phải kiểu Được gọi`); continue }
    const fields = ((trig.config as { fields?: Array<{ key: string; required?: boolean }> } | null)?.fields ?? [])
    const inputs = inputsOf(s)
    const missing = fields.filter((f) => f.required !== false && blank(inputs[f.key])).map((f) => f.key)
    if (missing.length) { bad(`chưa điền trường bắt buộc của '${w.name}': ${missing.join(', ')}`); continue }
    const err = await descend(w.currentVersionId, p.workflowId ? [p.workflowId] : [], 1, s.kind === 'flow.each')
    if (err) { bad(`không dùng được '${w.name}': ${err}`); continue }
    children[s.id] = w.currentVersionId
  }
  return { children, issues }
}

/** Workflow cùng space (chưa lưu trữ) mà bản hiện hành có bước Gọi/Lặp trỏ tới `workflowId`. Cho lời báo khi xoá. */
export async function callersOf(tx: Tx, workflowId: string): Promise<Array<{ id: string; name: string }>> {
  const r = await tx.execute(sql`
    select c.id, c.name from workflow c
    join workflow_version v on v.id = c.current_version_id
    where c.archived_at is null and c.space_id = (select space_id from workflow where id = ${workflowId})
      and exists (select 1 from jsonb_array_elements(v.graph->'steps') s where s->>'kind' in ('flow.call','flow.each') and s->'config'->>'workflowId' = ${workflowId})
    order by c.name, c.id`)
  return r.rows as Array<{ id: string; name: string }>
}

type Version = { workflowId: string; graph: Graph; children: Record<string, string> | null }
/** Đọc bản (có nhớ) và tên workflow của bản. */
function versionReader(tx: Tx) {
  const cache = new Map<string, (Version & { name: string; version: number }) | null>()
  return async (id: string) => {
    if (!cache.has(id)) {
      const [v] = await tx.select({ workflowId: workflowVersion.workflowId, version: workflowVersion.version, graph: workflowVersion.graph, children: workflowVersion.children, name: workflow.name })
        .from(workflowVersion).innerJoin(workflow, eq(workflow.id, workflowVersion.workflowId)).where(eq(workflowVersion.id, id))
      cache.set(id, v ?? null)
    }
    return cache.get(id) ?? null
  }
}

export type TreeWrite = WriteOf & { /** Tên workflow con chứa thao tác (vắng: của chính đồ). */ childName?: string; /** Bản con chứa thao tác. */ versionId?: string
  /** Mã workflow con và số phiên bản của bản con chứa thao tác. */ childId?: string; childVersion?: number }

/**
 * Thao tác ghi qua kết nối của đồ và của cả cây workflow con theo bản ghim `children` (T3: người bật cha đồng ý cho cả thao tác của con).
 * Mỗi bản con tính một lần. Không ghim (bản nháp chưa xuất bản): chỉ của đồ.
 */
export async function writesOfTree(tx: Tx, graph: Graph, children: Record<string, string> | null | undefined): Promise<TreeWrite[]> {
  const read = versionReader(tx)
  const out: TreeWrite[] = [...writesOf(graph)]
  const seen = new Set<string>()
  const walk = async (g: Graph, pins: Record<string, string> | null | undefined): Promise<void> => {
    for (const s of g.steps) {
      const vid = isCall(s) ? pins?.[s.id] : undefined
      if (!vid || seen.has(vid) || seen.size >= MAX_VISITS) continue
      seen.add(vid)
      const v = await read(vid)
      if (!v) continue
      out.push(...writesOf(v.graph).map((w) => ({ ...w, childName: v.name, versionId: vid, childId: v.workflowId, childVersion: v.version })))
      await walk(v.graph, v.children)
    }
  }
  await walk(graph, children)
  return out
}

/** Mọi bước của đồ và của cả cây workflow con theo bản ghim (mỗi bản con một lần), kèm tên workflow con chứa bước. Cho thẻ gọi workflow (NC25b). */
export async function stepsOfTree(tx: Tx, graph: Graph, children: Record<string, string> | null | undefined): Promise<Array<{ step: Step; childName?: string }>> {
  const read = versionReader(tx)
  const out: Array<{ step: Step; childName?: string }> = graph.steps.map((step) => ({ step }))
  const seen = new Set<string>()
  const walk = async (g: Graph, pins: Record<string, string> | null | undefined): Promise<void> => {
    for (const s of g.steps) {
      const vid = isCall(s) ? pins?.[s.id] : undefined
      if (!vid || seen.has(vid) || seen.size >= MAX_VISITS) continue
      seen.add(vid)
      const v = await read(vid)
      if (!v) continue
      out.push(...v.graph.steps.map((step) => ({ step, childName: v.name })))
      await walk(v.graph, v.children)
    }
  }
  await walk(graph, children)
  return out
}

/**
 * MISSING_APPROVAL qua workflow con (spec 6, 8): bước Gọi/Lặp mà dữ liệu ngoài của đồ tới được, gọi cây con có thao tác ghi không qua Chờ duyệt TRONG con
 * (dữ liệu vào con từ kích hoạt Được gọi). Thẻ duyệt ở đồ cha là cửa (giấy phép) khi phủ bước Gọi/Lặp (`childGated`: Lặp cần thẻ duyệt lô) và mọi thao tác
 * ghi lộ ra của cây con khoá được tham số lúc mở thẻ (`grantPlan`); không thì báo, gợi ý đặt Chờ duyệt trong con.
 * `extraSources`: bước Gọi/Lặp mà con mang dữ liệu ngoài về (`childTaintSources`), tính là nguồn ngoài như bước đọc ngoài.
 */
export async function childApprovalIssues(tx: Tx, graph: Graph, children: Record<string, string> | null | undefined, extraSources: readonly string[] = []): Promise<GraphIssue[]> {
  if (!children) return []
  const read = versionReader(tx)
  const memo = new Map<string, { workflow: string; step: string } | null>()
  /** Bước ghi đầu tiên lộ ra trong cây từ bản `vid` (đi theo bước Gọi tới được từ kích hoạt). */
  const exposed = async (vid: string, depth: number): Promise<{ workflow: string; step: string } | null> => {
    if (memo.has(vid)) return memo.get(vid)!
    memo.set(vid, null) // chặn vòng (đã kiểm ở pinnedChildren, đây chỉ phòng)
    const v = await read(vid)
    let hit: { workflow: string; step: string } | null = null
    if (v && depth <= CHAIN_LIMITS.depth) {
      const trig = triggerOf(v.graph)
      const w = trig ? exposedWrites(v.graph, [trig.id])[0] : undefined
      if (w) hit = { workflow: v.name, step: w.name }
      else if (trig) {
        const reach = reachableFrom(v.graph, [trig.id])
        for (const s of v.graph.steps) {
          const next = isCall(s) && reach.has(s.id) ? v.children?.[s.id] : undefined
          if (next && (hit = await exposed(next, depth + 1))) break
        }
      }
    }
    memo.set(vid, hit)
    return hit
  }
  /** Bước của cây con (từ bản `vid`) mà giấy phép từ thẻ ở trên không phủ được trong khi dữ liệu vẫn tới được thao tác ghi. */
  const ungranted = async (vid: string, item: boolean, depth: number): Promise<{ workflow: string; step: string; why: string } | null> => {
    const v = await read(vid)
    if (!v || depth > CHAIN_LIMITS.depth) return null
    for (const p of grantPlan(v.graph, { item })) {
      const next = p.kind === 'write' ? undefined : v.children?.[p.step.id]
      if (p.kind === 'write') { if (p.blocked) return { workflow: v.name, step: p.step.name, why: p.blocked }; continue }
      if (!next || !(await exposed(next, depth + 1))) continue
      if (p.blocked) return { workflow: v.name, step: p.step.name, why: p.blocked }
      const deeper = await ungranted(next, false, depth + 1)
      if (deeper) return deeper
    }
    return null
  }
  const extra = new Set(extraSources)
  const sources = graph.steps.filter((s) => isExternalKind(s.kind) || extra.has(s.id))
  if (!sources.length) return []
  // Nguồn thêm (bước Gọi/Lặp) chỉ làm nhiễm các bước SAU nó (con nhận kết quả rồi mới nhiễm), không phải chính nó.
  const tainted = reachableFrom(graph, graph.steps.filter((s) => isExternalKind(s.kind)).map((s) => s.id))
  for (const id of extra) for (const e of graph.edges) if (e.from === id) for (const x of reachableFrom(graph, [e.to])) tainted.add(x)
  const issues: GraphIssue[] = []
  for (const s of graph.steps) {
    const vid = isCall(s) && tainted.has(s.id) ? children[s.id] : undefined
    if (!vid) continue
    const hit = await exposed(vid, 1)
    if (hit && childGated(graph, s.id, extraSources)) {
      const bad = await ungranted(vid, s.kind === 'flow.each', 1)
      if (bad) issues.push({ code: 'MISSING_APPROVAL', stepId: s.id, message: `Bước '${s.name}': thẻ duyệt phía trước không khoá được tham số của bước '${bad.step}' trong workflow '${bad.workflow}' (${bad.why}). Hãy đặt bước Chờ duyệt trong workflow đó, trước bước ghi` })
      continue
    }
    // Lặp đứng sau thẻ thường: thẻ không cấp giấy phép cho từng phần tử, gợi ý duyệt cả lô.
    const plainCard = s.kind === 'flow.each' && !batchCardOf(graph, s) && graph.steps.some((a) => a.kind === 'wait.approval' && reachableFrom(graph, [a.id]).has(s.id))
    const hint = plainCard ? `. Để duyệt từng phần tử, hãy dùng Chờ duyệt có danh sách và đặt ô danh sách của bước '${s.name}' là {{Thẻ.items}} của thẻ đó` : ''
    if (hit) issues.push({ code: 'MISSING_APPROVAL', stepId: s.id, message: `Bước '${s.name}' đưa dữ liệu từ ngoài vào workflow '${hit.workflow}', nơi bước '${hit.step}' ghi qua kết nối mà không qua bước Chờ duyệt (cổng cho phép) trong workflow đó${hint}` })
  }
  return issues
}

/**
 * NC25 (MISSING_APPROVAL chiều ngược): bước Gọi/Lặp có bản ghim mà cây con có nguồn ngoài tới được từ kích hoạt Được gọi (con tự nhận dữ liệu ngoài thì cha nhiễm
 * khi nhận kết quả, `flow.call.resume`). Ở đồ cha, các bước này tính là nguồn ngoài (`approvalIssues`).
 */
export async function childTaintSources(tx: Tx, graph: Graph, children: Record<string, string> | null | undefined): Promise<string[]> {
  if (!children) return []
  const read = versionReader(tx)
  const memo = new Map<string, boolean>()
  const taints = async (vid: string, depth: number): Promise<boolean> => {
    if (memo.has(vid)) return memo.get(vid)!
    memo.set(vid, false) // chặn vòng
    const v = await read(vid)
    const trig = v ? triggerOf(v.graph) : null
    let hit = false
    if (v && trig && depth <= CHAIN_LIMITS.depth) {
      const reach = reachableFrom(v.graph, [trig.id])
      hit = v.graph.steps.some((s) => s.id !== trig.id && reach.has(s.id) && isExternalKind(s.kind))
      for (const s of v.graph.steps) {
        if (hit) break
        const next = isCall(s) && reach.has(s.id) ? v.children?.[s.id] : undefined
        if (next) hit = await taints(next, depth + 1)
      }
    }
    memo.set(vid, hit)
    return hit
  }
  const out: string[] = []
  for (const s of graph.steps) {
    const vid = isCall(s) ? children[s.id] : undefined
    if (vid && await taints(vid, 1)) out.push(s.id)
  }
  return out
}

/**
 * NC25 (Lặp): cây từ bản `versionId` (chính bản đó và mọi bản con theo bản ghim `children`, kể cả con của con) có bước Chờ duyệt không.
 * Thân Lặp có Chờ duyệt thì danh sách tối đa 20 phần tử. Bước Gọi không có bản ghim thì không đi xuống được (bỏ qua). Quá trần lượt/độ sâu: true.
 */
export async function treeHasApproval(tx: Tx, versionId: string): Promise<boolean> {
  const read = versionReader(tx)
  const seen = new Set<string>()
  const walk = async (vid: string, depth: number): Promise<boolean> => {
    if (seen.has(vid)) return false
    // Không kiểm hết được (cây quá lớn, quá sâu): coi là có để giữ trần 20 (chặn chứ không đoán).
    if (seen.size >= MAX_VISITS || depth > CHAIN_LIMITS.depth) return true
    seen.add(vid)
    const v = await read(vid)
    if (!v) return false
    if (v.graph.steps.some((s) => s.kind === 'wait.approval')) return true
    for (const s of v.graph.steps) {
      const next = isCall(s) ? v.children?.[s.id] : undefined
      if (next && await walk(next, depth + 1)) return true
    }
    return false
  }
  return walk(versionId, 1)
}
