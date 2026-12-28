import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { emitReport, reportOption } from '../common.ts'
import { eq } from 'drizzle-orm'
import { createDb, runMigrations, schema } from '@aris/db'
import { createTestDatabase } from '@aris/testkit'
import { CASES } from './cases.ts'
import { formatReport, runCase, score, seed, type Attempt } from './harness.ts'

// Chạy trên model thật, tốn tiền, không nằm trong CI. Key chỉ lấy từ biến môi trường, không ghi ra tệp.
const { values: opt } = parseArgs({
  options: {
    model: { type: 'string', default: 'deepseek-flash' },
    'base-url': { type: 'string', default: 'https://api.deepseek.com/v1' },
    runs: { type: 'string', default: '1' },
    concurrency: { type: 'string', default: '4' },
    only: { type: 'string' },
    out: { type: 'string' },
    ...reportOption,
  },
})
const apiKey = process.env.DEEPSEEK_API_KEY
if (!apiKey) {
  console.error('Thiếu biến môi trường DEEPSEEK_API_KEY')
  process.exit(2)
}
const runs = Number(opt.runs)
const only = opt.only?.split(',')
const cases = CASES.filter((c) => !only || only.includes(c.group) || only.includes(c.id))
const queue = cases.flatMap((c) => Array.from({ length: runs }, (_, k) => ({ c, k })))
const master = randomBytes(32)
const t = await createTestDatabase()
let exitCode = 0
try {
  await runMigrations(t.ownerUrl)
  const { db, pool } = createDb(t.ownerUrl)
  try {
    await seed(db, master, { apiKey, baseUrl: opt['base-url'], model: opt.model, cases, runs })
    const attempts: Attempt[] = []
    let next = 0
    await Promise.all(Array.from({ length: Number(opt.concurrency) }, async () => {
      while (next < queue.length) {
        const { c, k } = queue[next++]!
        attempts.push(await runCase({ db, master }, c, k))
      }
    }))
    const rows = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.kind, 'memory_review'))
    const tokens = rows.reduce((s, r) => ({ input: s.input + r.inputTokens + r.cacheReadTokens, output: s.output + r.outputTokens }), { input: 0, output: 0 })
    const report = score(attempts)
    console.log(formatReport(report, { model: opt.model, runs, calls: rows.length, tokens }))
    if (opt.out) writeFileSync(opt.out, JSON.stringify({ model: opt.model, runs, tokens, calls: rows.length, report, attempts }, null, 2))
    if (report.secretLeaks) exitCode = 1
    emitReport(opt.report, { name: 'memory', model: opt.model, args: { runs, only: opt.only ?? null }, cases: report.groups.map((g) => ({ id: g.group, pass: g.pass === g.total, detail: `${g.pass}/${g.total}` })), metrics: { 'đạt': report.pass, 'tổng': report.total, 'lỗi': report.errors, 'lọt bí mật': report.secretLeaks }, exitCode })
  } finally { await pool.end() }
} finally { await t.drop() }
process.exit(exitCode)
