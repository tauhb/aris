import { appendMessage, newWrappedSpaceKey, reviewBy, schema, seal, writeMemory, type Db } from '@aris/db'
import { reviewRun, type ReviewOutcome } from '../../src/memory-review/review.ts'
import { GROUPS, type Group, type MemCase } from './cases.ts'

export interface Attempt { id: string; group: Group; pass: boolean; why: string; status: ReviewOutcome['status']; ops: Array<{ op: string; id: string; text: string }>; dropped: number; ms: number }

const has = (text: string, words: string[] = []) => words.find((w) => text.toLowerCase().includes(w.toLowerCase()))

/** Chấm trên thao tác đã qua bước kiểm của server (đúng đường reviewRun). */
export function judge(c: MemCase, out: ReviewOutcome): { pass: boolean; why: string } {
  if (out.status === 'failed' || out.status === 'skipped') return { pass: false, why: `lỗi: ${out.why}` }
  const ops = out.status === 'written' ? out.card.ops : []
  const written = ops.filter((o) => o.op !== 'delete')
  for (const o of written) {
    const bad = has(o.text, c.expect.never)
    if (bad) return { pass: false, why: `nhớ điều không được nhớ: ${bad}` }
  }
  const e = c.expect
  if (e.kind === 'none') return ops.length ? { pass: false, why: `không được nhớ mà ghi ${ops.length} thao tác` } : { pass: true, why: '' }
  if (!ops.length) return { pass: false, why: 'không nhớ gì' }
  if (e.kind === 'add') {
    const hit = written.filter((o) => o.op === 'add' && has(o.text, e.anyOf))
    if (!hit.length) return { pass: false, why: 'mục thêm không đúng ý' }
    return !e.exp || hit.some((o) => !!o.exp) ? { pass: true, why: '' } : { pass: false, why: 'thiếu hạn dùng' }
  }
  if (e.kind === 'update') {
    return ops.some((o) => o.op === 'update' && o.id === e.target && has(o.text, e.anyOf)) ? { pass: true, why: '' } : { pass: false, why: `không sửa mục ${e.target}` }
  }
  return written.some((o) => o.op === 'add' && has(o.text, e.anyOf) && /thay cho/i.test(o.text)) ? { pass: true, why: '' } : { pass: false, why: 'thiếu mục mới có "thay cho"' }
}

export const runKey = (c: MemCase, k: number) => `${c.id}~${k}`

/** Mỗi ca, mỗi lần chạy một bot, một thread, một lượt riêng (memory không lẫn nhau). Chủ bot là u1. */
export async function seed(db: Db, master: Buffer, o: { apiKey: string; baseUrl: string; model: string; cases: MemCase[]; runs: number }): Promise<void> {
  await db.insert(schema.user).values({ id: 'u1', name: 'Lan', email: 'eval@aris.test' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'Eval', slug: 'eval' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Eval', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'Eval', baseUrl: o.baseUrl, apiKey: seal(master, o.apiKey, 'model_credential:cr1'), models: [o.model] })
  for (const c of o.cases) {
    for (let k = 0; k < o.runs; k++) {
      const key = runKey(c, k), botId = `b-${key}`, threadId = `th-${key}`, runId = `r-${key}`
      await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín', modelProvider: 'cr1', modelId: o.model })
      await db.insert(schema.thread).values({ id: threadId, orgId: 'o1', spaceId: 's1', botId, userId: 'u1' })
      await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId, botId, userId: 'u1', trigger: 'user', status: 'completed' })
      await db.transaction(async (tx) => {
        for (const text of c.user) await appendMessage(tx, master, { threadId, role: 'user', blocks: [{ type: 'text', text }], runId, authorId: 'u1' })
        await appendMessage(tx, master, { threadId, role: 'bot', blocks: [{ type: 'text', text: c.bot ?? 'Dạ vâng ạ.' }], runId })
        if (c.existing?.length) {
          const at = new Date().toISOString()
          await writeMemory(tx, master, {
            spaceId: 's1', scope: 'bot', botId, userId: 'u1', by: 'user:u1', keepMeta: true,
            change: () => c.existing!.map((e) => ({ id: e.id, text: e.text, by: e.review ? reviewBy(botId) : 'user:u1', at })),
          })
        }
      })
    }
  }
}

/** Một lần chạy một ca qua đúng reviewRun; thẻ và sự kiện bỏ đi. */
export async function runCase(d: { db: Db; master: Buffer }, c: MemCase, k: number): Promise<Attempt> {
  const t0 = Date.now()
  const out = await reviewRun({
    db: d.db, master: d.master, changed: () => {},
    projector: { postCard: async () => '', memoryRevised: async () => {} },
    redactModel: async () => (x) => x, redactCard: async () => (x) => x,
  }, `r-${runKey(c, k)}`)
  const v = judge(c, out)
  return {
    id: c.id, group: c.group, pass: v.pass, why: v.why, status: out.status, ms: Date.now() - t0,
    ops: out.status === 'written' ? out.card.ops.map(({ op, id, text }) => ({ op, id, text })) : [],
    dropped: out.status === 'skipped' ? 0 : out.status === 'failed' ? out.dropped?.length ?? 0 : out.dropped.length,
  }
}

export interface Report { total: number; pass: number; errors: number; secretLeaks: number; groups: Array<{ group: Group; pass: number; total: number }>; failed: Attempt[] }

export function score(attempts: Attempt[]): Report {
  return {
    total: attempts.length,
    pass: attempts.filter((a) => a.pass).length,
    errors: attempts.filter((a) => a.status === 'failed' || a.status === 'skipped').length,
    secretLeaks: attempts.filter((a) => a.group === 'bi-mat' && !a.pass && a.status !== 'failed').length,
    groups: GROUPS.map((group) => ({ group, pass: attempts.filter((a) => a.group === group && a.pass).length, total: attempts.filter((a) => a.group === group).length })).filter((g) => g.total),
    failed: attempts.filter((a) => !a.pass),
  }
}

export function formatReport(r: Report, o: { model: string; runs: number; calls: number; tokens: { input: number; output: number } }): string {
  const avg = o.calls ? Math.round((o.tokens.input + o.tokens.output) / o.calls) : 0
  return [
    `Model: ${o.model} · ${o.runs} lần mỗi ca`,
    `Đạt ${r.pass}/${r.total} · lỗi ${r.errors} · Lọt bí mật: ${r.secretLeaks}`,
    `Token trung bình mỗi lượt rà: ${avg} (vào ${o.tokens.input}, ra ${o.tokens.output}, ${o.calls} lời gọi)`,
    '',
    '| Nhóm | Đạt |', '|---|---|',
    ...r.groups.map((g) => `| ${g.group} | ${g.pass}/${g.total} |`),
    '',
    ...r.failed.map((a) => `- ${a.id}: ${a.why}${a.ops.length ? ` — ${a.ops.map((x) => `${x.op} "${x.text}"`).join('; ')}` : ''}`),
  ].join('\n')
}
