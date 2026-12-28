// NC6 eval kb-tra-loi với model embedding thật (kiểu OpenAI /v1/embeddings, 1.024 chiều). Chạy tay, tốn tiền, không nằm trong CI.
// Key chỉ lấy từ biến môi trường ARIS_KB_EVAL_KEY, không ghi ra tệp. Ví dụ:
//   ARIS_KB_EVAL_KEY=sk-... pnpm --filter @aris/runtime eval:kb -- --base-url https://api.openai.com/v1 --model text-embedding-3-small
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { createDb, runMigrations } from '@aris/db'
import { createTestDatabase } from '@aris/testkit'
import { emitReport, reportOption } from '../common.ts'
import { formatReport, runCases, score, seedKb } from './harness.ts'

const { values: opt } = parseArgs({
  options: {
    model: { type: 'string', default: 'text-embedding-3-small' },
    'base-url': { type: 'string', default: 'https://api.openai.com/v1' },
    out: { type: 'string' },
    ...reportOption,
  },
})
const apiKey = process.env.ARIS_KB_EVAL_KEY
if (!apiKey) {
  console.error('Thiếu biến môi trường ARIS_KB_EVAL_KEY')
  process.exit(2)
}
const master = randomBytes(32)
const t = await createTestDatabase()
try {
  await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl)
  try {
    const kid = await seedKb(s.db, a.db, master, { baseUrl: opt['base-url'], apiKey, model: opt.model })
    const at = await runCases(s.db, master, kid)
    const r = score(at)
    console.log(formatReport(at, r, opt.model))
    if (opt.out) writeFileSync(opt.out, JSON.stringify({ model: opt.model, report: r, attempts: at }, null, 2))
    emitReport(opt.report, { name: 'kb-tra-loi', model: opt.model, args: {}, cases: at.map((x) => ({ id: x.c.id, pass: x.c.group === 'b' ? x.noGuess : x.recall && x.citedOk, detail: x.c.question })),
      metrics: { 'recall@5 a+c': r.recallAC, 'trích đúng a+c': r.citedAC, 'không đoán b': r.noGuessB }, exitCode: 0 })
  } finally { await s.pool.end(); await a.pool.end() }
} finally { await t.drop() }
