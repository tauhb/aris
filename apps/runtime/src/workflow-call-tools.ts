// NC25b: bot gọi workflow trong chat (spec mục 12): run_workflow, workflow_run_status.
// Người chạy là NGƯỜI CỦA LƯỢT (personOfTurn), không bao giờ lấy từ tham số. Kiểm theo thứ tự: loại phiên và trigger của lượt (R6), thành viên space,
// workflow đang bật và Được gọi, bot có trong danh sách được gọi, ép kiểu đầu vào; rồi mới tới cửa duyệt (Gate gọi `preview`).
// Chạy: chỉ khi người của lượt đã duyệt đúng thẻ này (quyết định áp dụng đúng một lần), hoặc được tự gọi (chủ cho tự gọi, lượt sạch, đồng ý của người đó phủ mọi thao tác ghi).
// Kết quả trả bot luôn bọc <external_data>; lần chạy nhiễm hay có kết quả thì lượt nhiễm.
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { triggerOf, type Graph, type Step } from '@aris/contracts/workflows'
import {
  callableByBot, chainOfBotRun, childOutput, claimDecisionApply, personOfTurn, readDecision, routinePerson, saveUserConsent, schema, stableJson, stepsOfTree, userConsent, WorkflowError, writesOfTree,
  type ConsentItem, type Db, type RunRow, type TreeWrite, type WorkflowRow,
} from '@aris/db'
import { HandError } from './computers/hub.ts'
import type { BridgeCall, BridgeResult } from './computers/bridge-calls.ts'
import { flatName, RUN_WORKFLOW_TOOL } from './approvals/classify.ts'
import { TEST_TOOL_DENIED } from './approvals/test.ts'
import { defangExternal, swapTagOpen } from './external-data.ts'
import { isGroupSession, isGuestSession, privateSession, type SessionKey } from './session-key.ts'
import { isRoomSession } from './session-thread.ts'
import { coerce, fieldsOf, KIND } from './workflows/steps/flow-call.ts'
import type { TestSessions } from './bot-test/spec-source.ts'
import type { Projector } from './projector.ts'
import type { WorkflowEngine } from './workflows/engine.ts'

const CALLS = ['wf.run', 'wf.status'] as const
export type WorkflowCallCall = Omit<BridgeCall, 'tool'> & { tool: (typeof CALLS)[number] }
export const isWorkflowCallTool = (tool: string): tool is WorkflowCallCall['tool'] => (CALLS as readonly string[]).includes(tool)

const DENIED = 'Gọi quy trình chỉ dùng được trong cuộc trò chuyện riêng với người dùng (kể cả qua API) hoặc lịch do người đặt. Nhóm, phòng, kênh khách, Theo dõi, chạy thử, việc do bot khác hay quy trình giao không gọi được.'
const ROUTINE_DENIED = 'Lịch chỉ gọi được quy trình mà chủ quy trình cho bot tự gọi, người đặt lịch đã đồng ý đúng các thao tác ghi, quy trình không gửi thư bằng Gmail của người chạy, space không đặt tối thiểu Hỏi, và lượt chưa đọc dữ liệu ngoài. Thiếu một điều kiện thì không gọi.'
export const SUBAGENT_WORKFLOW_DENIED = 'Bot con không gọi được quy trình.'
const NEED_CARD = 'Lần gọi này cần người dùng duyệt thẻ trước khi chạy. Gọi lại run_workflow để hiện thẻ.'
const STALE = 'Quy trình vừa có bản mới hoặc nội dung thẻ đã đổi kể từ lúc người dùng duyệt. Gọi lại run_workflow để người dùng duyệt lại.'
/** Lượt có người đứng sau, gọi được workflow: người nhắn trong chat, lượt API, lịch (R6). */
const TRIGGERS = ['user', 'api', 'routine']
const ENDED = ['succeeded', 'failed', 'cancelled']
/** Bước đợi người (duyệt, bấm link, thư trả lời) hay hẹn giờ: lần chạy sẽ không xong trong lúc chờ, trả ngay. */
const LONG_WAITS = ['approval', 'link', 'email', 'timer']
const WAIT_MS = 60_000
const POLL_MS = 2_000
const MAX_INPUT = 32 * 1024
const EXTERNAL_OPEN = '<external_data source="workflow">'
const EXTERNAL_CLOSE = '</external_data>'
const wrap = (s: string) => `${EXTERNAL_OPEN}${defangExternal(s)}${EXTERNAL_CLOSE}`
const unwrap = (s: string) => {
  const t = s.trim()
  return t.startsWith(EXTERNAL_OPEN) && t.endsWith(EXTERNAL_CLOSE) ? swapTagOpen(t.slice(EXTERNAL_OPEN.length, t.length - EXTERNAL_CLOSE.length), '&lt;', '<') : s
}
const cut = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n)}…` : s)
/** Giá trị trên thẻ: một dòng, cắt thì ghi rõ để người duyệt biết còn phần không thấy. */
const shown = (v: unknown, n: number) => { const f = flatName(v, Number.MAX_SAFE_INTEGER); return f.length > n ? `${f.slice(0, n)}… (đã cắt)` : f }
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : '')

class Fail extends Error { constructor(public code: string, message: string) { super(message) } }

interface Turn { spaceId: string; orgId: string; botId: string; runId: string; person: string; personName: string
  /** Lượt chính hay một lượt liên quan cùng bot đã nhiễm. */ tainted: boolean; routine: boolean; /** Space đặt tối thiểu Hỏi: không tự gọi. */ spaceAsk: boolean }
/** Thư gửi bằng Gmail của người chạy (Gửi tin tới email, Chờ thư trả lời): không thuộc đồng ý kết nối, luôn cần thẻ. */
interface Mail { to: string; stepName: string; childName?: string }
/** Số bước có tác dụng ngoài nhưng không mượn quyền của người chat. */
interface Others { table: number; message: number; task: number }
type Field = ReturnType<typeof fieldsOf>[number]
interface Plan {
  w: WorkflowRow; versionId: string; version: number; graph: Graph; fields: Field[]; input: Record<string, unknown>
  writes: TreeWrite[]; /** Tham số mẫu của từng thao tác ghi (theo bản chứa nó). */ args: Map<TreeWrite, unknown>; labels: Map<string, string>
  /** Chủ cho bot tự gọi (R2). */ auto: boolean; /** Đồng ý đã lưu của người của lượt phủ mọi thao tác ghi (khoá và chữ ký). */ covered: boolean
  mails: Mail[]; others: Others
}
/** Được tự gọi: chủ cho, lượt (cả lượt liên quan) sạch, đồng ý phủ mọi thao tác ghi, không gửi thư bằng Gmail của người chạy, space không tối thiểu Hỏi. */
const autoOf = (turn: Turn, plan: Plan) => plan.auto && !turn.tainted && plan.covered && !plan.mails.length && !turn.spaceAsk

export interface WorkflowCallToolsOptions {
  db: Db; master: Buffer
  engine: Pick<WorkflowEngine, 'start' | 'onRunSettled'>
  /** Đánh nhiễm lượt (Gate.taint). */
  taint(p: { botId: string; runId: string; source: string }): Promise<void>
  tests?: Pick<TestSessions, 'get'>
  /** Chờ tối đa (ms) trước khi trả mã lần chạy; mặc định 60 giây. */
  waitMs?: number
  pollMs?: number
  /** Đăng và cập nhật thẻ kết quả trong chat khi lần chạy chưa xong trong thời gian chờ (không mở lượt bot mới). */
  projector?: Pick<Projector, 'postCard' | 'updateCardIf'>
}

export class WorkflowCallTools {
  constructor(private d: WorkflowCallToolsOptions) {}

  async handleCall(scope: string, m: WorkflowCallCall): Promise<BridgeResult> {
    const res = (ok: boolean, text: string): BridgeResult => ({ type: 'computer.result', callId: m.callId, ok, text })
    try {
      if (m.subagentId) throw new Fail('DENIED', SUBAGENT_WORKFLOW_DENIED)
      const a: Record<string, unknown> = obj(m.args) ? { ...m.args } : {}
      // Mã lời gọi và lượt liên quan do bridge gắn (không phải tham số của bot): khoá chống chạy lặp, khoá của quyết định duyệt, nhiễm.
      const toolCallId = typeof a.toolCallId === 'string' ? a.toolCallId : ''
      const relatedRunIds = ids(a.relatedRunIds)
      delete a.toolCallId; delete a.relatedRunIds
      const turn = await this.guard(scope, { ...m, relatedRunIds })
      if (m.tool === 'wf.run') return res(true, JSON.stringify(await this.run(turn, a, toolCallId, m.session)))
      return res(true, JSON.stringify(await this.status(turn, a)))
    } catch (e) {
      const f = failOf(e)
      if (f) return res(false, `[${f.code}] ${f.message}`)
      console.warn(`[wf-call] ${m.tool} lỗi ${(e as Error).name}: ${(e as Error).message}`)
      return res(false, '[INTERNAL] Gọi quy trình lỗi, thử lại sau.')
    }
  }

  /** Thẻ của run_workflow cho cửa duyệt, và có được tự gọi không. Không gọi được thì BAD_PARAMS: cửa duyệt từ chối, không hiện thẻ. */
  async preview(p: { botId: string; session: SessionKey; runId?: string; relatedRunIds?: string[]; args: unknown }): Promise<{ summary: string; auto: boolean; person: string; personName: string }> {
    try {
      const turn = await this.guard(null, { botId: p.botId, session: p.session, runId: p.runId, relatedRunIds: p.relatedRunIds })
      const plan = await this.plan(turn, obj(p.args) ? p.args : {})
      const auto = autoOf(turn, plan)
      // R6: lịch không có ai bấm thẻ: thiếu điều kiện tự gọi thì từ chối, không hiện thẻ.
      if (turn.routine && !auto) throw new Fail('DENIED', ROUTINE_DENIED)
      return { summary: cardText(turn, plan), auto, person: turn.person, personName: turn.personName }
    } catch (e) {
      const f = failOf(e)
      if (f) throw new HandError('BAD_PARAMS', `[${f.code}] ${f.message}`)
      throw e
    }
  }

  /** Người của lượt và space: phiên riêng (không khách, nhóm, phòng, chạy thử), lượt người nhắn/API/lịch có người (không Theo dõi), còn là thành viên space. */
  private async guard(scope: string | null, m: { botId: string; session?: SessionKey; runId?: string; relatedRunIds?: string[] }): Promise<Turn> {
    const db = this.d.db
    const [b] = await db.select({ spaceId: schema.bot.spaceId, orgId: schema.bot.orgId }).from(schema.bot).where(and(eq(schema.bot.id, m.botId), isNull(schema.bot.archivedAt)))
    if (!b || (scope !== null && `space:${b.spaceId}` !== scope)) throw new Fail('DENIED', 'bot không thuộc runner này')
    const session = m.session ?? privateSession(m.botId)
    if (isGuestSession(session) || isGroupSession(session) || await isRoomSession(db, session)) throw new Fail('DENIED', DENIED)
    if (await this.d.tests?.get(session)) throw new Fail('DENIED', TEST_TOOL_DENIED)
    const [run] = m.runId ? await db.select({ trigger: schema.run.trigger, botId: schema.run.botId, tainted: schema.run.tainted }).from(schema.run).where(eq(schema.run.id, m.runId)) : []
    if (!run || run.botId !== m.botId || !TRIGGERS.includes(run.trigger)) throw new Fail('DENIED', DENIED)
    const person = await personOfTurn(db, { session, runId: m.runId })
    if (!person) throw new Fail('DENIED', DENIED)
    const routine = run.trigger === 'routine'
    if (routine) {
      // Lịch có người (routinePerson), không phải Theo dõi. Người của lượt phải đúng người đặt lịch.
      const [r] = await db.select({ kind: schema.routine.kind, createdBy: schema.routine.createdBy, userId: schema.routine.userId }).from(schema.routineRun)
        .innerJoin(schema.routine, eq(schema.routine.id, schema.routineRun.routineId)).where(eq(schema.routineRun.runId, m.runId!)).limit(1)
      if (!r || r.kind !== 'routine' || routinePerson(r) !== person) throw new Fail('DENIED', DENIED)
    }
    const [mem] = await db.select({ name: schema.user.name }).from(schema.spaceMember).innerJoin(schema.user, eq(schema.user.id, schema.spaceMember.userId))
      .where(and(eq(schema.spaceMember.spaceId, b.spaceId), eq(schema.spaceMember.userId, person)))
    if (!mem) throw new Fail('DENIED', 'Người dùng của lượt này không còn trong space.')
    // Nhiễm như cửa duyệt tính: lượt chính hoặc lượt liên quan cùng bot mà lời gọi mang theo.
    const related = (m.relatedRunIds ?? []).filter((x) => x !== m.runId)
    const dirty = run.tainted || (related.length > 0 && (await db.select({ id: schema.run.id }).from(schema.run)
      .where(and(inArray(schema.run.id, related), eq(schema.run.botId, m.botId), eq(schema.run.tainted, true))).limit(1)).length > 0)
    const [pol] = await db.select({ min: schema.spaceApprovalPolicy.minMode }).from(schema.spaceApprovalPolicy).where(eq(schema.spaceApprovalPolicy.spaceId, b.spaceId))
    return { spaceId: b.spaceId, orgId: b.orgId, botId: m.botId, runId: m.runId!, person, personName: mem.name, tainted: dirty, routine, spaceAsk: pol?.min === 'ask' }
  }

  /** Workflow bot này gọi được (đang bật, bản hiện hành là Được gọi, bot có trong danh sách), đầu vào đã ép kiểu, thao tác ghi của cả cây và đồng ý của người. */
  private async plan(turn: Turn, a: Record<string, unknown>): Promise<Plan> {
    const ref = unwrap(str(a.workflow)).trim()
    if (!ref) throw new Fail('INVALID', 'Cần workflow (mã hoặc tên quy trình, xem list_workflows).')
    return this.d.db.transaction(async (tx) => {
      const W = schema.workflow, V = schema.workflowVersion
      const rows = await tx.select({ w: W, graph: V.graph, children: V.children, version: V.version }).from(W).innerJoin(V, eq(V.id, W.currentVersionId))
        .where(and(eq(W.spaceId, turn.spaceId), isNull(W.archivedAt), eq(W.status, 'on'), or(eq(W.id, ref), sql`lower(${W.name}) = lower(${ref})`)))
      const pool: Array<(typeof rows)[number] & { auto: boolean }> = []
      for (const r of rows) {
        if (triggerOf(r.graph)?.kind !== 'trigger.call') continue
        const c = await callableByBot(tx, { workflowId: r.w.id, botId: turn.botId })
        if (c) pool.push({ ...r, auto: c.auto })
      }
      // Workflow không gọi được (không có, tắt, không phải Được gọi, bot không trong danh sách) đều cùng một lời: không lộ là có tồn tại.
      const hit = pool.find((r) => r.w.id === ref) ?? (pool.length === 1 ? pool[0] : undefined)
      if (!hit && pool.length > 1) throw new Fail('INVALID', `Có ${pool.length} quy trình trùng tên ${wrap(cut(ref))}: dùng mã (list_workflows) để chỉ rõ.`)
      if (!hit) throw new Fail('NOT_FOUND', `Không có quy trình gọi được ${wrap(cut(ref))}. Xem list_workflows (callable).`)
      const fields = fieldsOf(hit.graph)
      const input = botInput(fields, a.inputs)
      const writes = await writesOfTree(tx, hit.graph, hit.children as Record<string, string> | null)
      const consent = await userConsent(tx, { workflowId: hit.w.id, userId: turn.person })
      const covered = writes.every((x) => consent?.items.some((i) => i.key === x.key && i.sig !== null && i.sig === x.sig) ?? false)
      // Tham số mẫu cho thẻ: đọc từ đúng bản chứa thao tác (đồ chính hay bản con đã ghim).
      const args = new Map<TreeWrite, unknown>()
      const graphs = new Map<string, Graph>()
      const childVids = [...new Set(writes.flatMap((x) => (x.versionId ? [x.versionId] : [])))]
      if (childVids.length) for (const v of await tx.select({ id: V.id, graph: V.graph }).from(V).where(inArray(V.id, childVids))) graphs.set(v.id, v.graph)
      for (const x of writes) {
        const g = x.versionId ? graphs.get(x.versionId) : hit.graph
        args.set(x, (g?.steps.find((s) => s.id === x.stepId)?.config as { args?: unknown } | undefined)?.args ?? {})
      }
      // Thư bằng Gmail của người chạy và các bước có tác dụng ngoài khác, trong cả cây con đã ghim.
      const mails: Mail[] = []
      const others: Others = { table: 0, message: 0, task: 0 }
      for (const { step, childName } of await stepsOfTree(tx, hit.graph, hit.children as Record<string, string> | null)) {
        const to = mailTo(step)
        if (to !== null) mails.push({ to, stepName: step.name, ...(childName ? { childName } : {}) })
        else if (step.kind === 'table.write') others.table++
        else if (step.kind === 'send.message') others.message++
        else if (step.kind === 'bot.task') others.task++
      }
      const cids = [...new Set(writes.map((x) => x.connectorId))]
      const labels = new Map(cids.length ? (await tx.select({ id: schema.connector.id, label: schema.connector.label }).from(schema.connector)
        .where(and(eq(schema.connector.orgId, turn.orgId), inArray(schema.connector.id, cids)))).map((c) => [c.id, c.label]) : [])
      return { w: hit.w, versionId: hit.w.currentVersionId!, version: hit.version, graph: hit.graph, fields, input, writes, args, labels, auto: hit.auto, covered, mails, others }
    })
  }

  private async run(turn: Turn, a: Record<string, unknown>, toolCallId: string, session?: SessionKey) {
    if (!toolCallId) throw new Fail('DENIED', NEED_CARD)
    const db = this.d.db
    const plan = await this.plan(turn, a)
    const dedupeKey = `bot:${turn.botId}:${turn.runId}:${toolCallId}`
    // Lời gọi lặp (runner gọi lại cùng mã lời gọi): trả lần chạy đã tạo, không kiểm thẻ lại.
    const [old] = await db.select().from(schema.workflowRun).where(and(eq(schema.workflowRun.workflowId, plan.w.id), eq(schema.workflowRun.dedupeKey, dedupeKey)))
    if (old) return this.result(turn, await this.settle(old.id))
    const dec = await db.transaction((tx) => readDecision(tx, this.d.master, { runId: turn.runId, toolCallId }))
    // Chỉ quyết định của chính người của lượt bấm trên thẻ (cửa duyệt chỉ cho người đó bấm) mới là duyệt; quyết định khác (chế độ, luật) không tính.
    const approved = !!dec && dec.tool === RUN_WORKFLOW_TOOL && dec.botId === turn.botId && dec.verdict === 'allow' && dec.source === 'user' && dec.decidedBy === turn.person
    const autoOk = autoOf(turn, plan)
    // R6: lịch luôn cần điều kiện tự gọi, thẻ không thay được.
    if (turn.routine && !autoOk) throw new Fail('DENIED', ROUTINE_DENIED)
    if (approved) {
      if (dec!.summary !== cardText(turn, plan)) throw new Fail('STALE', STALE)
    } else if (!autoOk) throw new Fail('DENIED', NEED_CARD)
    const items: ConsentItem[] = []
    for (const x of plan.writes) if (!items.some((i) => i.key === x.key && i.sig === x.sig)) items.push({ key: x.key, sig: x.sig })
    const chain = await db.transaction((tx) => chainOfBotRun(tx, turn.runId))
    const started = await this.d.engine.start({
      workflowId: plan.w.id, mode: 'real', trigger: 'bot', input: plan.input, tainted: turn.tainted, runAs: turn.person, triggeredBy: turn.person, chain,
      consent: items, dedupeKey, expectVersionId: plan.versionId, background: true,
      onCreate: async (tx) => {
        // Kiểm lại trong giao dịch tạo lần chạy: chủ vừa gỡ bot khỏi danh sách hay người vừa rời space thì không chạy.
        if (!(await callableByBot(tx, { workflowId: plan.w.id, botId: turn.botId }))) throw new Fail('NOT_FOUND', `Không có quy trình gọi được ${wrap(cut(plan.w.name))}.`)
        const [mem] = await tx.select({ u: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, turn.spaceId), eq(schema.spaceMember.userId, turn.person)))
        if (!mem) throw new Fail('DENIED', 'Người dùng của lượt này không còn trong space.')
        if (!approved) return
        // Quyết định dùng đúng một lần, cùng giao dịch với lần chạy; duyệt thẻ là đồng ý của người này cho các thao tác ghi (R1).
        if (!(await claimDecisionApply(tx, dec!.id))) throw new Fail('DENIED', 'Thẻ duyệt này đã được dùng.')
        if (items.length) await saveUserConsent(tx, { workflowId: plan.w.id, userId: turn.person, items })
      },
    })
    const r = await this.settle(started.runId)
    // Chưa xong khi hết thời gian chờ (hay đang chờ người): chat hiện thẻ kết quả, cập nhật khi xong; không tự mở lượt bot mới.
    if (!ENDED.includes(r.status)) await this.followInChat(turn, plan.w.id, plan.w.name, r, session)
    return this.result(turn, r)
  }

  /** Thẻ "workflow-run" trong chat của lượt: chỉ tên, trạng thái và đường tới lần chạy (không kết quả, không giá trị). Lỗi đăng thẻ không làm hỏng lần chạy. */
  private async followInChat(turn: Turn, workflowId: string, name: string, r: RunRow, session?: SessionKey): Promise<void> {
    const p = this.d.projector
    if (!p) return
    const card = (status: string) => ({ kind: 'workflow-run', runId: r.id, workflowId, name: flatName(name, 80), status })
    try {
      const messageId = await p.postCard(session ?? turn.botId, turn.runId, card(r.status))
      const tick = async (): Promise<void> => {
        // Nghe trước khi đọc: lần chạy dừng giữa lúc đọc và lúc nghe thì không lỡ.
        const off = this.d.engine.onRunSettled(r.id, () => { void tick() })
        try {
          const [cur] = await this.d.db.select({ status: schema.workflowRun.status }).from(schema.workflowRun).where(eq(schema.workflowRun.id, r.id))
          if (!cur) { off(); return }
          await p.updateCardIf(messageId, (c) => (c.status === cur.status ? undefined : { ...c, status: cur.status }))
          if (ENDED.includes(cur.status)) off()
        } catch (e) { off(); console.warn(`[wf-call] cập nhật thẻ kết quả lỗi: ${(e as Error).message}`) }
      }
      await tick()
    } catch (e) { console.warn(`[wf-call] đăng thẻ kết quả lỗi: ${(e as Error).message}`) }
  }

  private async status(turn: Turn, a: Record<string, unknown>) {
    const id = str(a.id).trim()
    if (!id) throw new Fail('INVALID', 'Cần id (runId trả về từ run_workflow).')
    const R = schema.workflowRun
    // Chỉ lần chạy chính bot này gọi trong lượt có cùng người: bot khác, người khác, kích hoạt khác đều không thấy.
    const [r] = await this.d.db.select().from(R).where(and(eq(R.id, id), eq(R.spaceId, turn.spaceId), eq(R.trigger, 'bot'), eq(R.triggeredBy, turn.person), isNull(R.parentRunId),
      sql`starts_with(${R.dedupeKey}, ${`bot:${turn.botId}:`})`))
    if (!r) throw new Fail('NOT_FOUND', 'Không thấy lần chạy này. Chỉ xem được lần chạy bạn gọi cho chính người dùng này.')
    return this.result(turn, r)
  }

  /** Chờ lần chạy kết thúc hay dừng chờ người/giờ (tối đa `waitMs`) bằng lắng nghe engine, đọc lại mỗi `pollMs` (kết thúc ở tiến trình khác). Không giữ giao dịch trong lúc chờ. */
  private async settle(runId: string): Promise<RunRow> {
    const deadline = Date.now() + (this.d.waitMs ?? WAIT_MS)
    for (;;) {
      // Đăng ký nghe trước khi đọc: lần chạy dừng giữa lúc đọc và lúc nghe thì không lỡ tin.
      let wake!: () => void
      const signal = new Promise<void>((resolve) => { wake = resolve })
      const off = this.d.engine.onRunSettled(runId, () => wake())
      try {
        const [r] = await this.d.db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
        if (!r) throw new Fail('NOT_FOUND', 'Không thấy lần chạy.')
        const left = deadline - Date.now()
        if (ENDED.includes(r.status) || left <= 0 || (r.status === 'waiting' && await this.longWait(runId))) return r
        let t: ReturnType<typeof setTimeout> | undefined
        await Promise.race([signal, new Promise<void>((resolve) => { t = setTimeout(resolve, Math.min(this.d.pollMs ?? POLL_MS, left)) })])
        clearTimeout(t)
      } finally { off() }
    }
  }

  private async longWait(runId: string): Promise<boolean> {
    const S = schema.workflowStepRun
    const [s] = await this.d.db.select({ id: S.id }).from(S).where(and(eq(S.runId, runId), eq(S.status, 'waiting'), inArray(S.waitReason, LONG_WAITS))).limit(1)
    return !!s
  }

  /** Kết quả cho bot: mã, trạng thái, kết quả Trả kết quả (bọc, là dữ liệu). Lần chạy nhiễm hay có kết quả thì lượt nhiễm. Lỗi chỉ có mã, không có giá trị. */
  private async result(turn: Turn, r: RunRow) {
    let output: unknown
    if (r.status === 'succeeded') {
      try { output = await this.d.db.transaction((tx) => childOutput(tx, this.d.master, r)) } catch { output = undefined }
    }
    const has = output !== undefined && !(obj(output) && !Object.keys(output).length)
    if (r.tainted || has) await this.d.taint({ botId: turn.botId, runId: turn.runId, source: 'quy trình' })
    let error: string | undefined
    if (r.status === 'failed') {
      const [s] = await this.d.db.select({ code: schema.workflowStepRun.errorCode }).from(schema.workflowStepRun)
        .where(and(eq(schema.workflowStepRun.runId, r.id), eq(schema.workflowStepRun.status, 'failed'))).orderBy(sql`${schema.workflowStepRun.seq} desc`).limit(1)
      error = s?.code ?? 'OTHER_ERROR'
    }
    const note = r.status === 'waiting' ? 'Đang chờ (người duyệt, bấm link, thư trả lời hay hẹn giờ trong quy trình). Bạn không duyệt thay được; xem lại sau bằng workflow_run_status.'
      : ENDED.includes(r.status) ? undefined : 'Chưa xong; xem lại sau bằng workflow_run_status.'
    return { runId: r.id, status: r.status, ...(has ? { output: wrap(stableJson(output)) } : {}), ...(error ? { error } : {}), ...(note ? { note } : {}) }
  }
}

/** Đầu vào từ tham số của bot: chỉ trường của kích hoạt Được gọi, giá trị chữ/số/đúng sai (không biến, không đối tượng), ép theo kiểu trường. Lời lỗi chỉ có tên trường. */
function botInput(fields: Field[], raw: unknown): Record<string, unknown> {
  if (raw !== undefined && raw !== null && !obj(raw)) throw new Fail('INVALID', 'inputs phải là object {mã trường: giá trị}.')
  const r = (raw ?? {}) as Record<string, unknown>
  if (stableJson(r).length > MAX_INPUT) throw new Fail('INVALID', 'inputs quá lớn (tối đa 32 KB).')
  const known = new Set(fields.map((f) => f.key))
  const extra = Object.keys(r).find((k) => !known.has(k))
  if (extra !== undefined) throw new Fail('INVALID', `Quy trình không có trường ${wrap(cut(extra, 30))}. Các trường: ${fields.map((f) => f.key).join(', ') || '(không có)'}.`)
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    const v = r[f.key]
    if (v !== undefined && v !== null && typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') throw new Fail('INVALID', `Trường ${wrap(f.name)} cần ${KIND[f.type]}.`)
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) {
      if (f.required !== false) throw new Fail('INVALID', `Thiếu trường bắt buộc ${wrap(f.name)} (${f.key}).`)
      continue
    }
    const c = coerce(f, v)
    if (c === undefined) throw new Fail('INVALID', `Trường ${wrap(f.name)} cần ${KIND[f.type]}.`)
    out[f.key] = c
  }
  return out
}

/** Thẻ duyệt: tên, bản, người chạy, giá trị các trường, thao tác ghi kèm tham số mẫu. Đổi bản, đầu vào hay thao tác ghi thì thẻ khác (STALE khi chạy). */
function cardText(turn: Turn, p: Plan): string {
  const lines = [`Chạy quy trình "${flatName(p.w.name, 80)}" · bản ${p.version}`, `Chạy dưới tên ${flatName(turn.personName, 60)}`]
  if (p.fields.length) {
    lines.push('Trường nhập:')
    for (const f of p.fields.slice(0, 20)) lines.push(`• ${flatName(f.name, 40)}: ${f.key in p.input ? shown(String(p.input[f.key]), 160) : '(trống)'}`)
  }
  if (p.writes.length) {
    lines.push('Thao tác ghi qua kết nối:')
    for (const x of p.writes.slice(0, 20)) {
      const via = x.via.kind === 'mine' ? `kết nối của ${flatName(turn.personName, 40)}` : 'kết nối dùng chung'
      lines.push(`• ${flatName(p.labels.get(x.connectorId) ?? x.connectorId, 40)} · ${flatName(x.op, 60)} · ${via} · ${where(x)} · tham số ${shown(stableJson(p.args.get(x) ?? {}), 160)}`)
    }
    if (p.writes.length > 20) lines.push(`… và ${p.writes.length - 20} thao tác khác`)
  }
  if (p.mails.length) {
    // Thư đi từ hộp thư của chính người chạy: người duyệt thấy người nhận (giá trị hay biến như trong quy trình), không tự gọi được.
    for (const m of p.mails.slice(0, 20)) lines.push(`• Gửi thư từ Gmail của ${flatName(turn.personName, 40)}: tới ${shown(m.to, 160)} · ${where(m)}`)
    if (p.mails.length > 20) lines.push(`… và ${p.mails.length - 20} thư khác`)
  }
  const o = [p.others.table ? `${p.others.table} ghi bảng` : '', p.others.message ? `${p.others.message} gửi tin thành viên/kênh` : '', p.others.task ? `${p.others.task} giao việc bot` : ''].filter(Boolean)
  if (o.length) lines.push(`Thao tác khác (không dùng quyền của ${flatName(turn.personName, 40)}): ${o.join(', ')}`)
  if (!p.writes.length && !p.mails.length && !o.length) lines.push('Không có thao tác ghi qua kết nối.')
  return lines.join('\n')
}

const where = (x: { stepName: string; childName?: string }) => `bước "${flatName(x.stepName, 40)}"${x.childName ? ` của quy trình con "${flatName(x.childName, 40)}"` : ''}`
/** Người nhận của bước gửi thư bằng Gmail của người chạy (Gửi tin tới email: Gmail nếu người chạy đã nối, không thì hộp thư hệ thống; Chờ thư trả lời: luôn Gmail). */
function mailTo(s: Step): string | null {
  const c = (s.config ?? {}) as Record<string, unknown>
  if (s.kind === 'wait.email') return str(c.to)
  if (s.kind === 'send.message' && c.to === 'email') return str(c.address)
  return null
}
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x).slice(0, 50) : [])

const failOf = (e: unknown): { code: string; message: string } | null => {
  if (e instanceof Fail) return { code: e.code, message: e.message }
  if (e instanceof WorkflowError) return { code: e.code === 'FORBIDDEN' ? 'DENIED' : e.code, message: e.message }
  return null
}
