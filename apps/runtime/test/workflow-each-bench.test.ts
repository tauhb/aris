// NC25a Task 15: đo bước Lặp 100 phần tử, thân 3 bước không gọi ngoài (handler thật: Tính toán, Điều kiện, Tính toán, rồi Trả kết quả).
// Chỉ chạy khi đặt ARIS_BENCH=1 (đo thời gian, không phải test hành vi). Đếm truy vấn bằng cách bọc pg.Client.prototype.query;
// truy vấn của chính vòng chờ (settle) được trừ ra.
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { createRequire } from 'node:module'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import type { Graph } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import { edge, env, freshSpace, G, kidsOf, master, runOf, S, setup, svc, teardown } from './workflow-children-helpers.ts'

const BENCH = !!process.env.ARIS_BENCH
beforeAll(async () => { if (BENCH) await setup() })
afterAll(async () => { if (BENCH) await teardown() })

const TRIG = 's_trig0001', EACH = 's_each0001', CT = 's_ctrig001', B1 = 's_body0001', B2 = 's_body0002', B3 = 's_body0003', RET = 's_ret00001'
const f = (key: string, formula: string) => ({ key, name: key, formula })

const childG = (): Graph => G([
  S(CT, 'trigger.call', 'Được gọi', { fields: [{ key: 'ten', name: 'Tên', type: 'text', required: false }] }),
  S(B1, 'data.transform', 'Tính 1', { fields: [f('a', `{{${CT}.index}} * 2`)] }),
  S(B2, 'logic.if', 'Điều kiện', { mode: 'all', conditions: [{ left: `{{${B1}.a}}`, op: 'gt', right: '0' }] }),
  S(B3, 'data.transform', 'Tính 2', { fields: [f('b', `{{${B1}.a}} + 1`)] }),
  S(RET, 'flow.return', 'Trả', { fields: [{ key: 'b', name: 'B', value: `{{${B3}.b}}` }] }),
], [edge(CT, 'next', B1), edge(B1, 'done', B2), edge(B2, 'true', B3), edge(B2, 'false', B3), edge(B3, 'done', RET)])

const parentG = (child: string, parallel: number): Graph => G([
  S(TRIG, 'trigger.manual', 'Bắt đầu', { fields: [] }),
  S(EACH, 'flow.each', 'Lặp', { list: `{{${TRIG}.items}}`, workflowId: child, inputs: { ten: '{{item.ten}}' }, parallel, onError: 'continue', maxItems: 100 }),
], [edge(TRIG, 'next', EACH)])

async function mk(graph: Graph, spaceId: string, children?: Record<string, string>) {
  const id = `bn-${randomUUID().slice(0, 8)}`, versionId = `v1-${id}`
  await env.db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId, name: id, draft: graph, createdBy: 'u1', status: 'on', runAs: 'u1' })
  await env.db.insert(schema.workflowVersion).values({ id: versionId, orgId: 'o1', spaceId, workflowId: id, version: 1, graph, publishedBy: 'u1', children: children ?? null })
  await env.db.update(schema.workflow).set({ currentVersionId: versionId }).where(eq(schema.workflow.id, id))
  return { id, versionId }
}

// pg là phụ thuộc của @aris/db (runtime không khai trực tiếp): lấy đúng bản db dùng.
const pg = createRequire(createRequire(import.meta.url).resolve('@aris/db'))('pg') as { Client: { prototype: { query: (...a: unknown[]) => unknown } } }
const counter = { on: false, n: 0 }
const orig = pg.Client.prototype.query
pg.Client.prototype.query = function (this: unknown, ...a: unknown[]) { if (counter.on) counter.n++; return orig.apply(this, a) }

for (const parallel of [5, 1]) {
  test.skipIf(!BENCH)(`đo: Lặp 100 phần tử, parallel ${parallel}, thân 3 bước`, async () => {
    const e = new WorkflowEngine({ db: env.db, master, svc, now: () => new Date() })
    const space = await freshSpace()
    const child = await mk(childG(), space)
    const parent = await mk(parentG(child.id, parallel), space, { [EACH]: child.versionId })
    const items = Array.from({ length: 100 }, (_, i) => ({ ten: `K${i + 1}` }))
    counter.n = 0; counter.on = true
    let polls = 0
    const t0 = performance.now()
    const r = await e.start({ workflowId: parent.id, mode: 'real', trigger: 'manual', input: { items }, tainted: false, runAs: 'u1' })
    for (;;) {
      await e.idle()
      polls++
      const st = (await runOf(r.runId)).status
      if (['succeeded', 'failed', 'cancelled'].includes(st)) break
      if (performance.now() - t0 > 180_000) throw new Error('quá 180 giây')
      await new Promise((res) => setTimeout(res, 20))
    }
    const ms = performance.now() - t0
    counter.on = false
    const queries = counter.n - polls
    const kids = await kidsOf(r.runId)
    console.log(`[BENCH] parallel=${parallel} items=100 thời gian=${(ms / 1000).toFixed(2)}s truy vấn≈${queries} (${(queries / 100).toFixed(1)}/phần tử) trạng thái=${(await runOf(r.runId)).status} con xong=${kids.filter((k) => k.status === 'succeeded').length}`)
    expect((await runOf(r.runId)).status).toBe('succeeded')
    expect(kids.filter((k) => k.status === 'succeeded')).toHaveLength(100)
  }, 200_000)
}
