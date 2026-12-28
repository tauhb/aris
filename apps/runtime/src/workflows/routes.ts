// NC19: `/internal/workflows/*`: API (đã kiểm quyền) chuyển thao tác chạy workflow vào bộ chạy.
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { getWorkflow, lastTestOutputs, readPins, schema, WorkflowError, type Db } from '@aris/db'
import { triggerOf, WORKFLOW_LIMITS, type Graph } from '@aris/contracts/workflows'
import type { WorkflowEngine } from './engine.ts'
import { coerce, fieldsOf } from './steps/flow-call.ts'

const STATUS = { NOT_FOUND: 404, INVALID: 400, LIMIT: 400, CONFLICT: 409, FORBIDDEN: 403, STALE: 409 } as const
const id = z.string().min(1).max(200)
const BODY = {
  start: z.object({ workflowId: id, input: z.unknown().optional(), runAs: id, mode: z.enum(['real', 'test']), trigger: z.enum(['manual', 'form', 'app']), tainted: z.boolean().optional(), triggeredBy: id.optional(), dedupeKey: z.string().min(1).max(100).optional(), expectVersionId: z.string().max(200).optional(), consent: z.array(z.object({ key: z.string().max(100), sig: z.string().max(100).nullable() })).max(100).optional() }),
  test: z.object({ workflowId: id, input: z.unknown().optional(), runAs: id, revision: z.number().int().optional() }),
  cancel: z.object({ runId: id, by: z.string().max(200).nullable() }),
  retry: z.object({ runId: id, useCurrentConfig: z.boolean(), consent: z.array(z.object({ key: z.string().max(100), sig: z.string().max(100) })).max(100).optional() }),
  skip: z.object({ runId: id, stepRunId: id.optional() }),
  'test-step': z.object({ workflowId: id, stepId: id, runAs: id, revision: z.number().int().optional() }),
  link: z.object({ runId: id, stepRunId: id, data: z.record(z.string(), z.unknown()) }),
  approval: z.object({ stepRunId: id, choice: z.string().max(200), proposal: z.string().nullable().optional(), by: z.string().max(200) }),
  'retry-needs-config': z.object({ runId: id }),
  'retry-consent': z.object({ runId: id }),
  'approvers-gone': z.object({ stepRunId: id }),
}

const BAD_INPUT = 'Dữ liệu trang gửi không khớp các trường của quy trình'
/** API nhận đầu vào sai bằng trường này (DAU_VAO_SAI), không theo lời. */
const BAD_INPUT_DATA = { reason: 'input' }
/**
 * Đầu vào từ trang App: chỉ các trường của kích hoạt Được gọi (bản hiện hành), giá trị chữ/số/đúng sai, ép theo kiểu trường; thiếu trường bắt buộc hay sai kiểu thì INVALID.
 * Lời lỗi cố định, không có tên hay giá trị (trang chỉ nhận mã). Bản hiện hành không phải Được gọi: để engine báo.
 */
async function appInput(db: Db, workflowId: string, raw: unknown): Promise<Record<string, unknown>> {
  const [r] = await db.select({ graph: schema.workflowVersion.graph }).from(schema.workflow)
    .innerJoin(schema.workflowVersion, eq(schema.workflowVersion.id, schema.workflow.currentVersionId)).where(eq(schema.workflow.id, workflowId))
  if (!r || triggerOf(r.graph as Graph)?.kind !== 'trigger.call') return {}
  if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) throw new WorkflowError('INVALID', BAD_INPUT, BAD_INPUT_DATA)
  const given = (raw ?? {}) as Record<string, unknown>
  const fields = fieldsOf(r.graph as Graph)
  if (Object.keys(given).some((k) => !fields.some((f) => f.key === k))) throw new WorkflowError('INVALID', BAD_INPUT, BAD_INPUT_DATA)
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    const v = given[f.key]
    if (v !== undefined && v !== null && typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') throw new WorkflowError('INVALID', BAD_INPUT, BAD_INPUT_DATA)
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) {
      if (f.required !== false) throw new WorkflowError('INVALID', BAD_INPUT, BAD_INPUT_DATA)
      continue
    }
    const c = coerce(f, v)
    if (c === undefined) throw new WorkflowError('INVALID', BAD_INPUT, BAD_INPUT_DATA)
    out[f.key] = c
  }
  return out
}

export interface WorkflowRoutesDeps { db: Db; master: Buffer; now?: () => Date }

/**
 * Các thao tác chạy trả ngay khi trạng thái đã ghi (lần chạy mới, bước đã nhận sự kiện); vòng đi bước chạy nền trong engine (`background`), engine theo dõi để đóng chờ được.
 */
export function workflowRoutes(engine: Pick<WorkflowEngine, 'start' | 'cancel' | 'retry' | 'skipWait' | 'testStep' | 'retryNeedsConfig' | 'retryConsentNeeded' | 'wake'>, d: WorkflowRoutesDeps): Hono {
  const app = new Hono()

  const op = <K extends keyof typeof BODY>(name: K, f: (b: z.infer<(typeof BODY)[K]>) => Promise<unknown>) => {
    app.post(`/${name}`, async (c) => {
      const parsed = BODY[name].safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ code: 'INVALID', message: 'Yêu cầu không hợp lệ' }, 400)
      try {
        return c.json(await f(parsed.data as z.infer<(typeof BODY)[K]>) as object)
      } catch (e) {
        if (!(e instanceof WorkflowError)) throw e
        // reason: mã phụ máy đọc (chỉ 'input' của appInput); không gửi data khác của lỗi ra ngoài.
        return c.json({ code: e.code, message: e.message, ...(e.data?.reason === 'input' ? { reason: 'input' } : {}) }, STATUS[e.code])
      }
    })
  }

  op('start', async (b) => {
    // NC25b trang App: API đã kiểm người bấm, trang, mã gắn và người bật. Ở đây: chỉ chạy thật, luôn nhiễm (T4), phải có người bấm và mã chống trùng,
    // đầu vào ép theo các trường của kích hoạt Được gọi của bản hiện hành (engine kiểm lại bản đó là Được gọi trong giao dịch tạo lần chạy).
    if (b.trigger === 'app') {
      if (b.mode !== 'real' || !b.triggeredBy || !b.dedupeKey || b.consent) throw new WorkflowError('INVALID', 'Yêu cầu không hợp lệ')
      const input = await appInput(d.db, b.workflowId, b.input)
      return engine.start({ workflowId: b.workflowId, mode: 'real', trigger: 'app', input, tainted: true, runAs: b.runAs, triggeredBy: b.triggeredBy, background: true, dedupeKey: b.dedupeKey })
    }
    return engine.start({ workflowId: b.workflowId, mode: b.mode, trigger: b.mode === 'test' ? 'manual' : b.trigger, input: b.input ?? {}, tainted: b.trigger === 'form' || (b.tainted ?? false), runAs: b.runAs, background: true, ...(b.mode === 'real' && b.dedupeKey ? { dedupeKey: b.dedupeKey } : {}), ...(b.mode === 'real' && b.expectVersionId ? { expectVersionId: b.expectVersionId } : {}), ...(b.mode === 'real' && b.consent ? { consent: b.consent } : {}) })
  })
  // Chạy thử cả workflow: như start với mode 'test' (graph từ bản nháp).
  op('test', (b) => engine.start({ workflowId: b.workflowId, mode: 'test', trigger: 'manual', input: b.input ?? {}, tainted: false, runAs: b.runAs, background: true, ...(b.revision !== undefined ? { expectRevision: b.revision } : {}) }))
  op('cancel', async (b) => { await engine.cancel(b.runId, b.by); return { ok: true } })
  op('retry', async (b) => { await engine.retry(b.runId, { useCurrentConfig: b.useCurrentConfig, background: true, ...(b.consent?.length ? { consent: b.consent } : {}) }); return { ok: true } })
  op('skip', async (b) => { await engine.skipWait(b.runId, { background: true, ...(b.stepRunId ? { stepRunId: b.stepRunId } : {}) }); return { ok: true } })
  op('retry-needs-config', async (b) => ({ needs: await engine.retryNeedsConfig(b.runId) }))
  op('retry-consent', (b) => engine.retryConsentNeeded(b.runId))

  op('test-step', async (b) => {
    // Runtime tự đọc nháp, ghim và đầu ra các lần thử gần nhất (API không phải gửi dữ liệu thử).
    const { wf, pins, lastOutputs } = await d.db.transaction(async (tx) => {
      const wf = await getWorkflow(tx, b.workflowId)
      return { wf, pins: await readPins(tx, d.master, wf), lastOutputs: await lastTestOutputs(tx, d.master, wf.id) }
    })
    // W1: người bấm thấy revision nào thì chạy đúng bản nháp đó; và engine kiểm lại revision của bản nháp đã đọc ở đây (nháp có thể đổi giữa lúc đọc và lúc chụp).
    if (b.revision !== undefined && wf.draftRevision !== b.revision) throw new WorkflowError('STALE', 'Bản nháp vừa được lưu bản mới, tải bản mới rồi chạy lại')
    return engine.testStep({ workflowId: wf.id, stepId: b.stepId, runAs: b.runAs, pins, lastOutputs, graph: wf.draft, background: true, expectRevision: wf.draftRevision })
  })

  op('link', async (b) => {
    if (Buffer.byteLength(JSON.stringify(b.data)) > WORKFLOW_LIMITS.linkDataBytes) throw new WorkflowError('INVALID', 'Dữ liệu gửi kèm quá lớn (tối đa 8 KB)')
    // Chỉ trả lời đúng bước chờ link mà trang đã thấy khi người dùng bấm; bước đó không còn chờ (đã bấm rồi, hết hạn) thì không làm gì.
    // Không lấy "bước đang chờ hiện giờ": bấm đôi sẽ trả lời luôn bước chờ link kế tiếp của cùng lần chạy.
    const [s] = await d.db.select({ id: schema.workflowStepRun.id }).from(schema.workflowStepRun)
      .where(and(eq(schema.workflowStepRun.id, b.stepRunId), eq(schema.workflowStepRun.runId, b.runId), eq(schema.workflowStepRun.status, 'waiting'), eq(schema.workflowStepRun.waitReason, 'link')))
    if (!s) return { ok: false }
    // Chờ đoạn đầu commit: ok:true nghĩa là bước đã nhận dữ liệu. Hai POST đồng thời: engine khoá lần chạy, chỉ một cái áp dụng.
    return { ok: await engine.wake(s.id, { kind: 'link', data: b.data }, { background: true }) }
  })

  op('approval', async (b) => {
    // API đã ghi quyết định vào thẻ; ở đây chỉ đánh thức, và chỉ khi bước còn chờ duyệt.
    const [s] = await d.db.select({ status: schema.workflowStepRun.status, reason: schema.workflowStepRun.waitReason }).from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, b.stepRunId))
    if (!s) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy bước chờ duyệt')
    if (s.status !== 'waiting' || s.reason !== 'approval') throw new WorkflowError('CONFLICT', 'Bước này không còn chờ duyệt')
    await engine.wake(b.stepRunId, { kind: 'approval', choice: b.choice, proposal: b.proposal ?? '', by: b.by }, { background: true })
    return { ok: true }
  })

  // API vừa bỏ người duyệt cuối khỏi thẻ: bước đi tiếp (lỗi NO_APPROVER_LEFT). Bước không còn chờ duyệt thì không làm gì.
  op('approvers-gone', async (b) => ({ ok: await engine.wake(b.stepRunId, { kind: 'approvers_gone' }, { background: true }) }))

  return app
}
