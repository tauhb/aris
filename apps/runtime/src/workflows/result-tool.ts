// NC19: tool `workflow_result`: bot nộp kết quả cho bước workflow đang giao (spec 6.3). Chỉ ghi state của bước; bước được đánh thức khi lượt bot kết thúc.
import { and, eq } from 'drizzle-orm'
import { readStepState, schema, stepRunByBotRun, writeStepState, type Db } from '@aris/db'
import type { BridgeResult } from '../computers/bridge-calls.ts'
import type { BotField, BotTaskState } from './steps/bot-task.ts'
import type { RunEnd } from '../projector.ts'
import type { WorkflowEngine } from './engine.ts'
import type { SessionKey } from '../session-key.ts'
import type { Projector } from '../projector.ts'

export const WORKFLOW_CALLS = ['workflow.result'] as const
export const isWorkflowCall = (t: string) => (WORKFLOW_CALLS as readonly string[]).includes(t)

const NO_STEP = 'Lượt này không có bước workflow nào đang chờ kết quả'
const NUM = /^-?\d+(\.\d+)?$/

/** Kiểm fields theo khai báo; trả giá trị đã chuẩn hoá hoặc danh sách lỗi (tiếng Việt, để bot sửa). */
export function checkFields(defs: BotField[], raw: unknown): { ok: true; value: Record<string, unknown> } | { ok: false; errors: string[] } {
  const errors: string[] = []
  const value: Record<string, unknown> = {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['fields phải là một đối tượng {tên_trường: giá trị}'] }
  const given = raw as Record<string, unknown>
  for (const k of Object.keys(given)) if (!defs.some((f) => f.key === k)) errors.push(`Không có trường "${k}"; các trường hợp lệ: ${defs.map((f) => f.key).join(', ') || '(không có)'}`)
  for (const f of defs) {
    const v = given[f.key]
    if (v === undefined || v === null) { if (f.required !== false) errors.push(`Thiếu trường bắt buộc "${f.key}"`); continue }
    if (f.type === 'text') { if (typeof v === 'string') value[f.key] = v; else errors.push(`Trường "${f.key}" cần là chữ, nhận được ${JSON.stringify(v)}`) }
    else if (f.type === 'number') {
      const n = typeof v === 'number' ? v : typeof v === 'string' && NUM.test(v.trim()) ? Number(v) : NaN
      if (Number.isFinite(n)) value[f.key] = n; else errors.push(`Trường "${f.key}" cần là số, nhận được ${JSON.stringify(v)}`)
    } else if (f.type === 'bool') {
      const b = typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : null
      if (b !== null) value[f.key] = b; else errors.push(`Trường "${f.key}" cần là true hoặc false, nhận được ${JSON.stringify(v)}`)
    } else if (typeof v === 'string' && (f.choices ?? []).includes(v)) value[f.key] = v
    else errors.push(`Trường "${f.key}" cần là một trong: ${(f.choices ?? []).join(', ')}; nhận được ${JSON.stringify(v)}`)
  }
  return errors.length ? { ok: false, errors } : { ok: true, value }
}

export class WorkflowResultTool {
  constructor(private d: { db: Db; master: Buffer }) {}

  async handleCall(_scope: string, m: { callId: string; botId: string; runId?: string; tool: string; args: unknown }): Promise<BridgeResult> {
    const res = (ok: boolean, text: string): BridgeResult => ({ type: 'computer.result', callId: m.callId, ok, text })
    const runId = m.runId
    if (!runId) return res(false, NO_STEP)
    const args = (m.args && typeof m.args === 'object' ? m.args : {}) as { fields?: unknown }
    return this.d.db.transaction(async (tx): Promise<BridgeResult> => {
      const found = await stepRunByBotRun(tx, runId)
      if (!found) return res(false, NO_STEP)
      // Khoá dòng bước rồi kiểm lại: wake bot_done đang xử lý thì chờ nó xong.
      const [step] = await tx.select().from(schema.workflowStepRun).where(and(eq(schema.workflowStepRun.id, found.id))).for('update')
      if (!step || step.status !== 'waiting' || step.waitReason !== 'bot' || step.botRunId !== runId) return res(false, NO_STEP)
      const [run] = await tx.select({ botId: schema.run.botId }).from(schema.run).where(eq(schema.run.id, runId))
      if (!run || run.botId !== m.botId) return res(false, NO_STEP)
      const st = await readStepState<BotTaskState>(tx, this.d.master, step)
      if (!st) return res(false, NO_STEP)
      if (st.expired) return res(false, 'Bước này đã hết hạn chờ, kết quả nộp muộn không được nhận')
      if (st.submitted) return res(false, 'Kết quả đã được nộp rồi, không nộp lại')
      const checked = checkFields(st.fields, args.fields ?? {})
      if (!checked.ok) return res(false, `Kết quả chưa hợp lệ, sửa rồi gọi lại workflow_result:\n${checked.errors.map((e) => `- ${e}`).join('\n')}`)
      await writeStepState(tx, this.d.master, step, { ...st, submitted: checked.value })
      return res(true, 'Đã nhận kết quả')
    })
  }
}

/** Lượt bot kết thúc thì đánh thức bước workflow đang chờ nó (nếu có). Engine bỏ qua khi bước không còn waiting. */
export function attachBotWake(projector: Pick<Projector, 'onFinish'>, engine: Pick<WorkflowEngine, 'wake'>, db: Db): void {
  projector.onFinish(async (runId: string, status: RunEnd, error?: string) => {
    // Tách khỏi vòng: onFinish có thể chạy ngay trong lúc `call` của chính bước này đang giữ (hết hạn → huỷ lượt → onFinish), await wake ở đây là tự chờ mình.
    try {
      const s = await db.transaction((tx) => stepRunByBotRun(tx, runId))
      if (s) void engine.wake(s.id, { kind: 'bot_done', status, ...(error ? { error } : {}) }).catch((e) => console.error(`workflow: không đánh thức được bước chờ lượt bot ${runId}`, e))
    } catch (e) { console.error(`workflow: không tra được bước chờ lượt bot ${runId}`, e) }
  })
}

/**
 * Huỷ đúng lượt bot của một bước workflow (adapter của svc.supervisor.cancel): đã kết thúc thì thôi; còn trong hàng ('waiting') thì kết thúc 'cancelled'
 * kèm lý do (hàng của supervisor bỏ qua lượt đã kết thúc); đang chạy/queued thì dừng phiên của nó (mỗi phiên chỉ một lượt chạy, projector kết thúc 'cancelled').
 */
export async function cancelBotRun(d: { db: Db; projector: { cancelRun(runId: string, note: string): Promise<void> }; supervisor: { cancel(session: SessionKey): Promise<unknown> }; sessionOf(runId: string): Promise<SessionKey | undefined> }, runId: string, reason = 'Workflow đã huỷ việc này'): Promise<void> {
  const [r] = await d.db.select({ status: schema.run.status }).from(schema.run).where(eq(schema.run.id, runId))
  if (!r || r.status === 'completed' || r.status === 'failed' || r.status === 'cancelled') return
  if (r.status === 'waiting') { await d.projector.cancelRun(runId, reason); return }
  const session = await d.sessionOf(runId)
  if (session) await d.supervisor.cancel(session)
}
