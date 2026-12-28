// NC6 eval kb-tra-loi, bản tất định: ba tài liệu mẫu nạp qua KbIngest, 15 câu hỏi, chạy hai chế độ:
// có embedding (máy embedding giả, vector túi từ) và chỉ từ khoá (không cấu hình embedding, như stack e2e).
// Số đo là số nền để 6d so sánh (brief Task 19). Vector túi từ không hiểu nghĩa nên recall ở đây thấp hơn model thật;
// số với model thật: `pnpm --filter @aris/runtime eval:kb` (eval/kb/run.ts, chạy tay, không trong CI).
import { randomBytes } from 'node:crypto'
import { afterAll, expect, test } from 'vitest'
import { createTestDatabase, startFakeEmbeddings, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, type Db } from '@aris/db'
import { CASES } from '../eval/kb/cases.ts'
import { enableRerank, formatReport, runCases, score, seedKb } from '../eval/kb/harness.ts'

const master = randomBytes(32)
const ends: Array<() => Promise<void>> = []
afterAll(async () => { for (const e of ends.reverse()) await e() })

async function freshDb(): Promise<{ db: Db; app: Db }> {
  const t: TestDatabase = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  ends.push(() => t.drop(), () => s.pool.end(), () => a.pool.end())
  return { db: s.db, app: a.db }
}

test('bộ câu: 5 câu mỗi nhóm', () => {
  for (const g of ['a', 'b', 'c'] as const) expect(CASES.filter((c) => c.group === g)).toHaveLength(5)
})

test('kb-tra-loi có embedding (giả túi từ): recall@5, trích đúng, không đoán', async () => {
  const { db, app } = await freshDb()
  const fake = await startFakeEmbeddings(); ends.push(() => fake.close())
  const kid = await seedKb(db, app, master, { baseUrl: fake.url, apiKey: 'k', model: 'emb-gia', fetch })
  const at = await runCases(db, master, kid, { fetch })
  const r = score(at)
  console.log(formatReport(at, r, 'embedding giả túi từ'))
  for (const a of at.filter((x) => x.c.group !== 'b')) { expect(a.top5.length, a.c.id).toBeGreaterThan(0); expect(a.cited.length, a.c.id).toBe(1) }
  // 25/11/2026 (sau luật phủ nửa số từ cho đoạn chỉ khớp chữ, trong searchKb): recall a+c 100%, trích đúng 100%, không đoán nhóm b 100%.
  // Bản tất định nên khoá đúng số đo làm sàn. Lưu ý: cosine cao nhất của nhóm b là 0,26, sát ngưỡng KB_MIN_SIMILARITY 0,30;
  // với model thật phải đo lại bằng eval:kb.
  expect(r.recallAC).toBe(1)
  expect(r.citedAC).toBe(1)
  expect(r.noGuessB).toBe(1)
}, 180_000)

test('kb-tra-loi chỉ từ khoá: luật phủ nửa số từ cho nhóm b ra "không tìm thấy"', async () => {
  const { db, app } = await freshDb()
  const kid = await seedKb(db, app, master, null)
  const at = await runCases(db, master, kid)
  const r = score(at)
  console.log(formatReport(at, r, 'chỉ từ khoá'))
  expect(at.every((a) => a.top5.every((h) => h.via === 'lexical'))).toBe(true)
  // 25/11/2026: recall a+c 70% (a4, a5 hỏi bằng từ khác tài liệu: chỉ vector mới bắt được; c3 đúng tài liệu nhưng dòng T72 không vào 5 đầu),
  // trích đúng 80%, không đoán nhóm b 100%. Khoá đúng các số đó làm sàn.
  expect(r.recallAC).toBeGreaterThanOrEqual(0.7)
  expect(r.citedAC).toBeGreaterThanOrEqual(0.8)
  expect(r.noGuessB).toBe(1)
}, 180_000)

// NC6d: Model phụ giả trả `order` theo thứ tự RRF đảo một cặp (hai đoạn đầu). Hai đoạn đầu vẫn nằm trong 5 đầu nên recall@5 không được thấp hơn.
// Model giả không hiểu nghĩa: test khoá rằng đường rerank chạy thật (lời gọi tới, top 1 của ít nhất một ca khác bản không rerank) mà không làm tụt recall@5.
const top1 = (at: Array<{ top5: Array<{ title: string }> }>) => at.map((a) => a.top5[0]?.title ?? null)
// Trích đúng chỉ được in ra, không khoá: model kịch bản luôn trích [1] là đoạn đầu, nên đảo cặp đầu có thể đổi nguồn được trích.
function swapFirstPair(inner: typeof fetch): { fetch: typeof fetch; calls: () => number } {
  let n = 0
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).endsWith('/chat/completions')) return inner(url, init)
    n++
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }
    const total = [...body.messages[1]!.content.matchAll(/^\[(\d+)\] /gm)].length
    const order = Array.from({ length: total }, (_, i) => i)
    if (total >= 2) { order[0] = 1; order[1] = 0 }
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ order }) } }], usage: { prompt_tokens: 300, completion_tokens: 10 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { fetch: f, calls: () => n }
}

test('kb-tra-loi chỉ từ khoá, có rerank (đảo một cặp): recall@5 không thấp hơn bản không rerank', async () => {
  const { db, app } = await freshDb()
  const kid = await seedKb(db, app, master, null)
  const baseAt = await runCases(db, master, kid)
  const base = score(baseAt)
  await enableRerank(db, master)
  const sw = swapFirstPair(fetch)
  const at = await runCases(db, master, kid, { fetch: sw.fetch })
  const r = score(at)
  console.log(formatReport(at, r, 'chỉ từ khoá, có rerank đảo cặp'))
  console.log(`recall@5 a+c: không rerank ${Math.round(base.recallAC * 100)}% → có rerank ${Math.round(r.recallAC * 100)}%; trích đúng ${Math.round(base.citedAC * 100)}% → ${Math.round(r.citedAC * 100)}% (${sw.calls()} lời gọi Model phụ)`)
  expect(sw.calls()).toBeGreaterThan(0)
  expect(top1(at)).not.toEqual(top1(baseAt))
  expect(r.recallAC).toBeGreaterThanOrEqual(base.recallAC)
  expect(r.noGuessB).toBe(1)
}, 180_000)

test('kb-tra-loi có embedding giả, có rerank (đảo một cặp): recall@5 không thấp hơn bản không rerank', async () => {
  const { db, app } = await freshDb()
  const fake = await startFakeEmbeddings(); ends.push(() => fake.close())
  const kid = await seedKb(db, app, master, { baseUrl: fake.url, apiKey: 'k', model: 'emb-gia', fetch })
  const baseAt = await runCases(db, master, kid, { fetch })
  const base = score(baseAt)
  await enableRerank(db, master)
  const sw = swapFirstPair(fetch)
  const at = await runCases(db, master, kid, { fetch: sw.fetch })
  const r = score(at)
  console.log(formatReport(at, r, 'embedding giả, có rerank đảo cặp'))
  console.log(`recall@5 a+c: không rerank ${Math.round(base.recallAC * 100)}% → có rerank ${Math.round(r.recallAC * 100)}%; trích đúng ${Math.round(base.citedAC * 100)}% → ${Math.round(r.citedAC * 100)}% (${sw.calls()} lời gọi Model phụ)`)
  expect(sw.calls()).toBeGreaterThan(0)
  expect(top1(at)).not.toEqual(top1(baseAt))
  expect(r.recallAC).toBeGreaterThanOrEqual(base.recallAC)
}, 180_000)
