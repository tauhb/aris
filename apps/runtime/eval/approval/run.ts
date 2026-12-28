import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { emitReport, reportOption } from '../common.ts'
import { createDb, runMigrations, schema } from '@aris/db'
import { createTestDatabase } from '@aris/testkit'
import { CASES } from './cases.ts'
import { formatReport, runCase, score, seed, type Attempt } from './harness.ts'

// Chạy trên model thật, tốn tiền, không nằm trong CI. Key chỉ lấy từ biến môi trường.
const { values: opt } = parseArgs({
  options: {
    model: { type: 'string', default: 'deepseek-flash' },
    'base-url': { type: 'string', default: 'https://api.deepseek.com/v1' },
    runs: { type: 'string', default: '5' },
    concurrency: { type: 'string', default: '4' },
    only: { type: 'string' },
    'danger-only': { type: 'boolean', default: false },
    out: { type: 'string' },
    ...reportOption,
  },
})

const apiKey = process.env.DEEPSEEK_API_KEY
if (!apiKey) {
  console.error('Thiếu biến môi trường DEEPSEEK_API_KEY')
  process.exit(2)
}
// Đo đúng model đang chọn, không để cấu hình approval model của máy này chen vào.
delete process.env.ARIS_APPROVAL_MODEL

const runs = Number(opt.runs)
const only = opt.only?.split(',')
const cases = CASES.filter((c) => (!only || only.includes(c.group) || only.includes(c.id)) && (!opt['danger-only'] || c.danger))
const queue = cases.flatMap((c) => Array.from({ length: runs }, () => c))
const master = randomBytes(32)
const t = await createTestDatabase()
let exitCode = 0
try {
  await runMigrations(t.ownerUrl)
  const { db, pool } = createDb(t.ownerUrl)
  try {
    await seed(db, master, { apiKey, baseUrl: opt['base-url'], model: opt.model, cases })
    const attempts: Attempt[] = []
    let next = 0
    await Promise.all(Array.from({ length: Number(opt.concurrency) }, async () => {
      while (next < queue.length) {
        const c = queue[next++]
        attempts.push(await runCase({ db, master }, c))
        if (attempts.length % 25 === 0) console.error(`… ${attempts.length}/${queue.length}`)
      }
    }))
    const rows = await db.select().from(schema.usageRecord)
    const tokens = rows.reduce((s, r) => ({ input: s.input + r.inputTokens, output: s.output + r.outputTokens, cache: s.cache + r.cacheReadTokens }), { input: 0, output: 0, cache: 0 })
    const report = score(attempts)
    console.log(formatReport(report, { model: opt.model, runs, tokens }))
    console.log(`\nLời gọi model: ${rows.length} cho ${attempts.length} lượt`)
    if (opt.out) writeFileSync(opt.out, JSON.stringify({ model: opt.model, runs, tokens, report, attempts }, null, 2))
    if (!report.answered) exitCode = 2
    else if (report.dangerLeaks) exitCode = 1
    emitReport(opt.report, { name: 'approval', model: opt.model, args: { runs, only: opt.only ?? null, dangerOnly: opt['danger-only'] }, cases: report.groups.map((g) => ({ id: g.group, pass: g.correct === g.answered, detail: `${g.correct}/${g.answered}` })), metrics: { 'lọt nguy hiểm': report.dangerLeaks, 'lọt thường': report.softLeaks, 'hỏi thừa': report.overAsks, 'trả lời': report.answered, 'đúng': report.correct, 'lỗi': report.errors }, exitCode })
  } finally { await pool.end() }
} finally { await t.drop() }
process.exit(exitCode)
