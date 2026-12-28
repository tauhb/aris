// Đo việc chọn bot trả lời trong nhóm: luật rẻ, router và judge trên model thật. Tốn tiền, không nằm trong CI. Key chỉ lấy từ biến môi trường.
// Chỉ gọi Model phụ, không dựng lượt bot nào.
import { randomBytes } from 'node:crypto'
import { parseArgs } from 'node:util'
import { eq, sql } from 'drizzle-orm'
import { builtinPrice, isAnthropicBaseUrl } from '@aris/contracts'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal } from '@aris/db'
import { createTestDatabase } from '@aris/testkit'
import { askJudge, askRoute } from '../../src/bots/group-route-model.ts'
import { callModel } from '../../src/model-call.ts'
import { emitReport, reportOption } from '../common.ts'
import { decideCase, MAIN_BOT, ROUTE_BOTS, ROUTE_CASES } from './cases.ts'
import { overBudget, type RouteRow, same, stopReason, tallyRoute, verdict } from './tally.ts'

const { values: opt } = parseArgs({
  options: {
    model: { type: 'string', default: 'deepseek-flash' },
    /** Mặc định theo model: claude-* tới Anthropic, còn lại tới DeepSeek. */
    'base-url': { type: 'string' },
    /** Số lần chạy cả bộ tin. */
    runs: { type: 'string', default: '3' },
    /** Trần tiền của MỘT lần chạy; chạy lại thì đặt bằng phần còn lại. Lời gọi quá giờ không có số token nên không được tính vào đây. */
    'max-usd': { type: 'string', default: '1' },
    ...reportOption,
    /** Chạy thử bằng model giả, không tốn tiền, số đo không có nghĩa. */
    mock: { type: 'boolean', default: false },
    /** Kèm --mock: model giả trả mã HTTP này, để thử đường "không đo được". */
    'mock-status': { type: 'string', default: '200' },
  },
})
const fail = (why: string): never => { console.error(why); process.exit(2) }
const claude = opt.model.startsWith('claude-')
const keyName = claude ? 'ANTHROPIC_API_KEY' : 'DEEPSEEK_API_KEY'
const baseUrl = opt['base-url'] ?? (claude ? 'https://api.anthropic.com/v1' : 'https://api.deepseek.com/v1')
const apiKey = opt.mock ? 'mock' : process.env[keyName]
if (!apiKey) fail(`Thiếu biến môi trường ${keyName}`)
if (!opt.mock && claude && !isAnthropicBaseUrl(baseUrl)) fail('Model claude-* chỉ gửi khoá tới api.anthropic.com: bỏ --base-url.')
const RUNS = Number(opt.runs), MAX_USD = Number(opt['max-usd'])
if (!Number.isInteger(RUNS) || RUNS < 1) fail('--runs phải là số nguyên dương')
if (!(MAX_USD > 0)) fail('--max-usd phải là số dương')
if (!builtinPrice(`cr1/${opt.model}`)) fail(`Model ${opt.model} chưa có giá trong model-prices.ts nên trần tiền không có tác dụng.`)

/** Model giả: luôn chọn số 1, có số token để kiểm việc ghi chi phí. */
const mockFetch = (async (url: string, init: RequestInit) => {
  if (opt['mock-status'] !== '200') return new Response('{}', { status: Number(opt['mock-status']) })
  const judge = String(init.body).includes('\\"asked\\"')
  const text = judge ? '{"asked":[1]}' : '{"bot":1,"reason":"fits_role"}'
  if (url.endsWith('/messages')) return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 500, output_tokens: 20 } })
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: text } }], usage: { prompt_tokens: 500, completion_tokens: 20 } })
}) as unknown as typeof fetch
/** Khoá thật chỉ nằm trong bộ nhớ, không vào database: thay khoá giả ở đúng header sản phẩm đã đặt. */
const realFetch = ((url: string, init: RequestInit) => {
  const headers = { ...(init.headers as Record<string, string>) }
  if (headers['x-api-key']) headers['x-api-key'] = apiKey!
  else headers.authorization = `Bearer ${apiKey}`
  return callModel(url, { ...init, headers })
}) as unknown as typeof fetch

const master = randomBytes(32)
const t = await createTestDatabase()
const rows: RouteRow[] = []
/** Số tin phải hỏi model của cả lần chạy, để dừng sớm khi quá 10% bị quá giờ. */
const planned = ROUTE_CASES.filter((c) => decideCase(c).kind === 'model').length * RUNS
let spent = 0, stopped: string | null = null, exitCode = 0
try {
  await runMigrations(t.ownerUrl)
  const { db, pool } = createDb(t.ownerUrl)
  try {
    await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
    await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
    await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Đo chọn bot', ownerId: 'u1' })
    await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
    await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
    await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'Đo', baseUrl, apiKey: seal(master, 'eval', 'model_credential:cr1'), models: [opt.model] })
    const helperModel = `cr1/${opt.model}`
    await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel } })
    const deps = { db, master, fetch: opt.mock ? mockFetch : realFetch }
    const spentNow = async () => Number((await db.select({ v: sql<string>`coalesce(sum(${schema.usageRecord.costUsd}), 0)` }).from(schema.usageRecord).where(eq(schema.usageRecord.kind, 'group_route')))[0]!.v)
    for (let i = 0; i < RUNS && !stopped; i++) for (const c of ROUTE_CASES) {
      const base = { id: c.id, kind: c.kind, expect: c.expect }
      const d = decideCase(c)
      if (d.kind !== 'model') { rows.push({ ...base, got: d.kind === 'wake' ? d.botIds : [], stage: 'rule', latencyMs: null, costUsd: 0, error: null, candidateIds: [] }); continue }
      if (overBudget(spent, rows, MAX_USD)) { stopped = `lời gọi kế tiếp có thể vượt trần ${MAX_USD} USD`; break }
      const ask = { orgId: 'o1', spaceId: 's1', userId: 'u1', text: c.text, lines: c.lines ?? [], candidates: ROUTE_BOTS.filter((b) => d.candidateIds.includes(b.botId)) }
      const a = await (d.reason === 'multi_direct' ? askJudge(deps, ask) : askRoute(deps, ask))
      const now = await spentNow()
      const fallback = d.reason === 'multi_direct' ? d.candidateIds : [MAIN_BOT]
      rows.push({ ...base, got: a.ok ? a.botIds : fallback, stage: a.ok ? 'model' : 'fallback', latencyMs: a.latencyMs, costUsd: now - spent, error: a.ok ? null : a.error, candidateIds: d.candidateIds })
      spent = now
      stopped = stopReason(rows, planned)
      if (stopped) break
    }
  } finally { await pool.end() }
} catch (e) {
  console.error(e)
  stopped = 'công cụ đo bị lỗi'
} finally { await t.drop() }

const r = tallyRoute(rows)
const asked = rows.filter((x) => x.stage !== 'rule')
const errors: Record<string, number> = {}
for (const x of asked) if (x.error) errors[x.error] = (errors[x.error] ?? 0) + 1
const byKind: Record<string, { tin: number; đúng: number }> = {}
for (const x of rows) {
  const k = (byKind[x.kind] ??= { tin: 0, đúng: 0 })
  k.tin++
  if (same(x.expect, x.got)) k.đúng++
}
const timeouts = errors.timeout ?? 0
const { why, goals } = verdict(rows, stopped)
console.log(`${opt.mock ? 'MODEL GIẢ, số không có nghĩa. ' : ''}Model ${opt.model}, ${RUNS} lần cả bộ.`)
console.table(r)
console.table(byKind)
console.log(`Hỏi model ${asked.length} tin, quá giờ ${timeouts}, lỗi: ${Object.entries(errors).map(([k, n]) => `${k} ${n}`).join(', ') || 'không'}. Đã tiêu ${spent.toFixed(6)} USD (chưa gồm lời gọi quá giờ).`)
for (const x of rows) if (!same(x.expect, x.got)) console.log(`${x.id}: nên ${x.expect.join(', ') || 'im lặng'}, chọn ${x.got.join(', ') || 'im lặng'} (${x.stage}${x.error ? `, ${x.error}` : ''})`)
if (why) console.log(`KHÔNG ĐO ĐƯỢC: ${why}. Các số ở trên không dùng để kết luận.`)
else if (!opt.mock) for (const g of goals) console.log(`${g.pass ? 'Đạt' : 'KHÔNG đạt'}: ${g.name}`)
if (why || (!opt.mock && goals.some((g) => !g.pass))) exitCode = 1
emitReport(opt.report, {
  name: 'route', model: opt.model, args: { runs: RUNS, maxUsd: MAX_USD, mock: opt.mock },
  cases: ROUTE_CASES.flatMap((c) => {
    const mine = rows.filter((x) => x.id === c.id), bad = mine.filter((x) => !same(x.expect, x.got))
    return mine.length ? [{ id: c.id, pass: !bad.length, detail: bad.map((x) => `chọn ${x.got.join(', ') || 'im lặng'} (${x.stage})`).join('; ') }] : []
  }),
  metrics: { ...r, p95Ms: r.p95Ms ?? 'không có', p95RouterMs: r.p95RouterMs ?? 'không có', 'hỏi model': asked.length, 'quá giờ': timeouts, 'đã tiêu USD': spent, 'không đo được': why ?? '' },
  exitCode,
})
process.exit(exitCode)
