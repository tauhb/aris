// NC24: bước "Gọi kết nối" (spec 6). Đường gọi dùng chung với bot (connectors/invoke.ts); ở đây là phần của workflow:
// kiểm người chạy, đồng ý, cửa duyệt (approvedFor), giải và ép kiểu tham số, rồi gọi NGOÀI giao dịch (`call`) và áp kết quả.
//
// `run` (trong giao dịch của bước): CHỈ dùng ctx.tx, không mạng, không truy vấn nào ngoài giao dịch (tránh kẹt pool).
//   người chạy + kết nối (targetFor) → luật chặn → thao tác từ spec/bản lưu (chưa có bản lưu: để `call` nạp) → đồng ý (ghi) → giải tham số → approvedFor (ghi) → ép kiểu (nếu biết schema) → call.
// approvedFor chạy TRƯỚC mọi taintRun của dòng; lỗi trước cửa (thiếu kết nối, từ chối, đổi, đồng ý, NEEDS_APPROVAL, tham số) không làm lần chạy nhiễm.
// `call` (ngoài giao dịch): lấy lại targetFor + thao tác (nạp qua mạng nếu cần) + schema mới để ép kiểu, rồi invokeOp với móc beforeSend:
//   ngay trước khi gửi kiểm lại lần chạy/bước còn running, còn trong hạn, đồng ý và thẻ duyệt còn hợp lệ; không thì không gửi.
// Chữ của máy chủ ngoài (đã che bí mật, cắt 200) chỉ nằm ở error.output.server_text (cột mã hoá), lời lỗi luôn cố định; có chữ đó thì lần chạy nhiễm.
// Không bao giờ ném sau taintRun (ném hoàn tác nhiễm): luôn trả { error }.
import { and, eq } from 'drizzle-orm'
import { consentCovers, schema, writeKeyOf, writeSig, type Db } from '@aris/db'
import { idsToNames, sideEffectOf, type StepErrorCode } from '@aris/contracts/workflows'
import { ConnectorError } from '../../connectors/client.ts'
import { allowedPerm, blockedByRule, invokeOp, opCached, opOf, targetFor, type InvokeResult, type Target } from '../../connectors/invoke.ts'
import { approvedFor, ArgError, coerceArgs, resolveCallArgs } from '../approval-binding.ts'
import { cutBytes } from '../gmail.ts'
import type { StepCtx, StepHandler, StepResult } from '../types.ts'
import { taintRun, VarMissing } from '../vars.ts'

type Cfg = { connectorId: string; via: { kind: 'mine' } | { kind: 'shared'; connectionId: string }; op: string; opKind: 'read' | 'write' }
type Failure = Extract<StepResult, { error: unknown }>
type Op = { kind: 'read' | 'write'; inputSchema: unknown }
type Schema = Parameters<typeof coerceArgs>[1]

const MAX_OUT = 60 * 1024 // dưới trần 64 KB của đầu ra bước
const SERVER_TEXT = 200
const SEND_BUDGET_MS = 60_000
/** Nguyên nhân chắc là lỗi tạm (mạng, hết giờ, làm mới token chưa được): chỉ các mã này mới thử lại. */
const RETRY_CAUSES: ReadonlySet<string> = new Set(['NETWORK', 'TIMEOUT', 'REFRESH_UNAVAILABLE', 'HTTP_TEMP', 'EXPIRED', 'CHECK_FAILED'])
const fail = (code: StepErrorCode, message: string, o: { retryable?: boolean; serverText?: string } = {}): Failure =>
  ({ error: { code, message, ...(o.retryable ? { retryable: true } : {}), ...(o.serverText ? { output: { server_text: o.serverText } } : {}) } })
const flat = (s: string, max: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max)}…` : t }
/** Mã lỗi theo nguyên nhân gốc của module kết nối (khi không thử lại). */
const codeOfCause = (cause: string | undefined, fallback: StepErrorCode): StepErrorCode =>
  cause === 'NEEDS_REAUTH' || cause === 'UNSUPPORTED' || cause === 'NO_COMPOSIO_KEY' ? 'CONNECTOR_MISSING'
    : cause === 'BAD_PARAMS' ? 'INVALID_VALUE' : cause === 'DENIED' ? 'CONNECTOR_DENIED' : fallback

/** Người chạy, kết nối, luật chặn: bằng `db` (giao dịch của bước ở run, db thường ở call). */
async function pickTarget(ctx: StepCtx, c: Cfg, db: Db | StepCtx['tx']): Promise<{ ok: true; target: Target } | { ok: false; err: Failure }> {
  const userId = ctx.run.runAs
  if (!userId) return { ok: false, err: fail('CONNECTOR_DENIED', 'Lần chạy này không có người chạy để dùng kết nối') }
  const r = await targetFor(db, { orgId: ctx.workflow.orgId, spaceId: ctx.workflow.spaceId, userId, connectorId: c.connectorId, via: c.via })
  if (!r.ok) return { ok: false, err: fail(r.code, r.message) }
  if (await blockedByRule(db, r.target, c.op)) return { ok: false, err: fail('CONNECTOR_DENIED', 'Luật của space chặn thao tác này') }
  return { ok: true, target: r.target }
}

/** Kiểm thao tác đã biết: còn, không đổi từ đọc sang ghi, trong quyền kết nối. */
function checkOp(t: Target, c: Cfg, op: Op | null): Failure | null {
  if (!op) return fail('CONNECTOR_CHANGED', 'Thao tác không còn trong nguồn này')
  if (c.opKind === 'read' && op.kind === 'write') return fail('CONNECTOR_CHANGED', 'Thao tác đã đổi từ đọc sang ghi')
  if (!allowedPerm(t, { name: c.op, kind: op.kind })) return fail('CONNECTOR_DENIED', 'Kết nối này không cho thao tác này')
  return null
}

const NO_CONSENT = fail('CONNECTOR_DENIED', 'Quy trình chưa được đồng ý làm thao tác ghi này')

/** Lỗi khi nạp danh sách thao tác (chưa gửi gì): chỉ lỗi tạm mới thử lại. */
function loadFailure(e: unknown): Failure {
  const cause = e instanceof ConnectorError ? e.code : undefined
  const last = e instanceof ConnectorError ? e.lastStatus : undefined
  if ((cause && RETRY_CAUSES.has(cause)) || (last !== undefined && (last === 429 || last === 408 || last >= 500))) return fail('CONNECTOR_ERROR', 'Chưa tải được danh sách thao tác của nguồn, thao tác chưa gửi', { retryable: true })
  return fail(codeOfCause(cause, 'CONNECTOR_ERROR'), 'Chưa tải được danh sách thao tác của nguồn, thao tác chưa gửi')
}

/** Lỗi của invokeOp theo loại thao tác. `taint`: có chữ của máy chủ ngoài (lần chạy nhiễm). */
function failureOf(res: Extract<InvokeResult, { ok: false }>, write: boolean): { error: Failure; taint: boolean } {
  const http = res.status ? ` (HTTP ${res.status})` : ''
  const st = res.status
  const transient = !!res.cause && RETRY_CAUSES.has(res.cause)
  const retryable = write
    ? (res.phase === 'before' && transient) || (res.phase === 'rejected' && st === 429)
    : transient || st === 429 || st === 408 || (st !== undefined && st >= 500)
  if (res.phase === 'before' && res.cause === 'APPROVAL') return { error: fail('NEEDS_APPROVAL', res.message), taint: false }
  if (retryable) return { error: fail('CONNECTOR_ERROR', write ? `Chưa gửi được thao tác tới nguồn${http}, thao tác chưa chạy, có thể thử lại` : `Chưa gọi được nguồn${http}, có thể thử lại`, { retryable: true }), taint: false }
  if (write && res.phase === 'after') return { error: fail('INTERRUPTED', `${res.message}. Xem rồi chạy lại nếu cần`), taint: false }
  const code = codeOfCause(res.cause, res.code as StepErrorCode)
  // Chữ của máy chủ chỉ ở đầu ra (cột mã hoá): lời lỗi luôn cố định.
  if (res.phase === 'rejected' && res.detail) return { error: fail(code, res.message, { serverText: flat(res.detail, SERVER_TEXT) }), taint: true }
  return { error: fail(code, res.message), taint: false }
}

/** Đầu ra { text, data? }: quá 64 KB thì cắt text, bỏ data, đặt truncated. */
function outputOf(text: string, data: unknown): Record<string, unknown> {
  const d = typeof data === 'string' || data === undefined ? undefined : data
  const size = (o: unknown) => Buffer.byteLength(JSON.stringify(o))
  const full = d === undefined ? { text } : { text, data: d }
  if (size(full) <= MAX_OUT) return full
  let cap = MAX_OUT
  let cut = cutBytes(text, cap)
  while (size({ text: cut, truncated: true }) > MAX_OUT) { cap = Math.floor(cap / 2); cut = cutBytes(text, cap) }
  return { text: cut, truncated: true }
}

export const connector: StepHandler = {
  kind: 'connector.call',

  async run(ctx) {
    const c = ctx.config as Cfg
    const write = sideEffectOf(ctx.step)
    const p = await pickTarget(ctx, c, ctx.tx)
    if (!p.ok) return p.err
    // Thao tác: chỉ từ spec/bản lưu, không mạng. Chưa có bản lưu thì để `call` nạp (kiểm kind, quyền, ép kiểu ở đó).
    const op = await opCached(ctx.tx, p.target, c.op)
    if (op !== 'unknown') { const bad = checkOp(p.target, c, op); if (bad) return bad }
    if (write && ctx.run.mode !== 'test' && !consentCovers(ctx.run, { connectorId: c.connectorId, via: c.via, op: c.op }, writeSig(writeKeyOf({ connectorId: c.connectorId, via: c.via, op: c.op }), ctx.step))) return NO_CONSENT
    // config đã thành chữ (mọi biến → chữ): giải lại từ config gốc của bước để biến đúng kiểu giữ kiểu (R5).
    const raw = ((ctx.step.config as { args?: Record<string, unknown> } | null)?.args ?? {})
    let args: Record<string, unknown>
    try { args = resolveCallArgs(raw, { outputs: ctx.outputs, runVars: ctx.runVars }) } catch (e) {
      if (e instanceof VarMissing) return fail('VAR_MISSING', `Biến ${idsToNames(ctx.graph, e.ref)} chưa có giá trị`)
      throw e
    }
    if (write) {
      const ok = await approvedFor(ctx, { connectorId: c.connectorId, via: c.via, op: c.op, args })
      if (!ok.ok) return fail('NEEDS_APPROVAL', ok.why)
    }
    if (op !== 'unknown' && op) {
      try { coerceArgs(args, op.inputSchema as Schema) } catch (e) {
        if (e instanceof ArgError) return fail('INVALID_VALUE', e.message)
        throw e
      }
    }
    const svc = ctx.svc
    const stepRunId = ctx.stepRun.id
    return {
      call: async () => {
        const d = svc.connectors
        const t0 = Date.now()
        const budget = d.sendBudgetMs ?? SEND_BUDGET_MS
        let result: { stop: Failure } | { done: InvokeResult }
        try {
          // Quyền có thể đã đổi trong lúc chờ: lấy lại kết nối, thao tác và schema ngay trước khi gọi (nạp qua mạng nếu cần, ngoài giao dịch).
          const q = await pickTarget(ctx, c, d.db)
          if (!q.ok) result = { stop: q.err }
          else {
            let fresh: Op | null | Failure
            try { fresh = await opOf(d, q.target, c.op) } catch (e) { fresh = loadFailure(e) }
            const bad = fresh && 'error' in fresh ? fresh : checkOp(q.target, c, fresh as Op | null)
            if (bad) result = { stop: bad }
            else {
              let sent: Record<string, unknown> | null = null
              let argErr: Failure | null = null
              try { sent = coerceArgs(args, (fresh as Op).inputSchema as Schema) } catch (e) {
                if (!(e instanceof ArgError)) throw e
                argErr = fail('INVALID_VALUE', e.message)
              }
              if (argErr || !sent) result = { stop: argErr! }
              else {
                const beforeSend = async (): Promise<{ cause: string; message: string } | null> => {
                  if (Date.now() - t0 > budget) return { cause: 'EXPIRED', message: 'Quá hạn chờ gọi, thao tác chưa gửi' }
                  const [run] = await d.db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, ctx.run.id))
                  const [sr] = await d.db.select().from(schema.workflowStepRun).where(and(eq(schema.workflowStepRun.id, stepRunId), eq(schema.workflowStepRun.runId, ctx.run.id)))
                  if (!run || run.status !== 'running' || !sr || sr.status !== 'running') return { cause: 'ABORTED', message: 'Lần chạy hoặc bước không còn chạy, thao tác chưa gửi' }
                  if (write && run.mode !== 'test') {
                    if (!consentCovers(run, { connectorId: c.connectorId, via: c.via, op: c.op }, writeSig(writeKeyOf({ connectorId: c.connectorId, via: c.via, op: c.op }), ctx.step))) return { cause: 'CONSENT', message: NO_CONSENT.error.message }
                    // Thẻ duyệt còn hợp lệ (người duyệt còn quyền, tham số khớp): hỏi lại bằng dòng và lần chạy tươi.
                    const ok = await d.db.transaction((tx) => approvedFor({ ...ctx, tx, run, stepRun: sr }, { connectorId: c.connectorId, via: c.via, op: c.op, args }))
                    if (!ok.ok) return { cause: 'APPROVAL', message: ok.why }
                  }
                  return null
                }
                result = { done: await invokeOp(d, q.target, c.op, sent, { expectKind: c.opKind, beforeSend }) }
              }
            }
          }
        } catch {
          // Lỗi lạ: không biết đã gọi tới đâu. Ghi: không biết đã chạy chưa; đọc: chạy lại được.
          result = { stop: write ? fail('INTERRUPTED', 'Gặp lỗi không rõ khi gọi, chưa biết thao tác đã chạy hay chưa. Xem rồi chạy lại nếu cần') : fail('CONNECTOR_ERROR', 'Gặp lỗi không rõ khi gọi nguồn, có thể thử lại', { retryable: true }) }
        }
        return async (cx: StepCtx): Promise<StepResult> => {
          if ('stop' in result) return result.stop
          const res = result.done
          if (!res.ok) {
            const f = failureOf(res, write)
            if (f.taint) await taintRun(cx)
            return f.error
          }
          await taintRun(cx) // kết quả là dữ liệu từ ngoài
          return { port: 'done', output: outputOf(res.text, res.data) }
        }
      },
    }
  },
}
