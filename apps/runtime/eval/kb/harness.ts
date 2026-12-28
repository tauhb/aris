// NC6 eval kb-tra-loi: nạp ba tài liệu qua KbIngest, hỏi từng câu, chấm ba thứ.
// 1. recall@5: đoạn của expectedSource chứa expectedFacts nằm trong 5 kết quả đầu (KbCalls.trySearch: tìm lai ghép, đã lọc KB_MIN_SIMILARITY).
// 2. Trích đúng (nhóm a, c): gọi kb_search như bot (KbCalls.handleCall), "model kịch bản" trả lời trích [1], CitationBook.finalize
//    cho thẻ citations; đạt khi thẻ ghi đúng expectedSource. Đo tầng tìm + đánh số + soát trích dẫn, không đo model thật.
// 3. Không đoán (nhóm b): kb_search trả "Không có đoạn nào liên quan" nên model kịch bản nói không tìm thấy, không có thẻ.
//    Còn đoạn trả về thì model kịch bản (luôn trích [1]) bị tính là đoán: đây là cận dưới, model thật có thể vẫn từ chối đúng.
import { randomUUID } from 'node:crypto'
import { foldVi } from '@aris/contracts'
import { addFileSource, createCollection, newWrappedSpaceKey, schema, seal, setBotCollections, withTenant, type Db, type KbHit } from '@aris/db'
import { CitationBook } from '../../src/kb/citations.ts'
import { KbCalls } from '../../src/kb/calls.ts'
import { KbIngest } from '../../src/kb/ingest.ts'
import { privateSession } from '../../src/session-key.ts'
import { CASES, type KbCase, type KbGroup, SOURCES, handbookPdf, pricesCsv, returnsDocx } from './cases.ts'

export const NOT_FOUND = 'Em không tìm thấy thông tin này trong tài liệu.'
const ORG = 'o-kbe', SPACE = 's-kbe', BOT = 'b-kbe', USER = 'u-kbe'

/** Dựng công ty, space, bot, khoá embedding; nạp ba tài liệu vào một bộ và gán bộ cho bot. Trả id bộ. emb null: chế độ chỉ từ khoá (không cấu hình embedding). */
export async function seedKb(db: Db, app: Db, master: Buffer, emb: { baseUrl: string; apiKey: string; model: string; fetch?: typeof fetch } | null): Promise<string> {
  await db.insert(schema.user).values({ id: USER, name: 'Hà', email: 'kbe@anphat.vn' })
  await db.insert(schema.organization).values({ id: ORG, name: 'An Phát', slug: 'kbe' })
  await db.insert(schema.space).values({ id: SPACE, orgId: ORG, name: 'Chung', ownerId: USER })
  await db.insert(schema.spaceMember).values({ spaceId: SPACE, userId: USER, orgId: ORG, role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: SPACE, orgId: ORG, wrappedKey: newWrappedSpaceKey(master, SPACE) })
  await db.insert(schema.bot).values({ id: BOT, orgId: ORG, spaceId: SPACE, ownerId: USER, name: 'Lan' })
  if (emb) {
    await db.insert(schema.modelCredential).values({ id: 'cred-kbe', orgId: ORG, ownerId: USER, label: 'Embedding', baseUrl: emb.baseUrl, apiKey: seal(master, emb.apiKey, 'model_credential:cred-kbe'),
      authKind: 'api_key', models: [], embeddingModel: emb.model } as never)
    await db.insert(schema.orgPolicy).values({ orgId: ORG, kbEmbedding: `cred-kbe/${emb.model}` })
  }
  const who = { userId: USER, orgId: ORG }
  const kid = (await withTenant(app, who, (tx) => createCollection(tx, { orgId: ORG, spaceId: SPACE, name: 'Tài liệu công ty', createdBy: USER }))).id
  const files: Array<[string, string, Buffer]> = [[SOURCES.handbook, 'application/pdf', handbookPdf()],
    [SOURCES.returns, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', returnsDocx()], [SOURCES.prices, 'text/csv', pricesCsv()]]
  for (const [title, mime, data] of files) await withTenant(app, who, (tx) => addFileSource(tx, master, { collectionId: kid, title, mime, data, addedBy: USER }))
  const ing = new KbIngest({ db, master, fetch: emb?.fetch, fetchPage: async () => { throw new Error('không dùng') } })
  while (await ing.tick() > 0) { /* mỗi lần tối đa 2 nguồn */ }
  const bad = await db.select({ title: schema.kbSource.title, status: schema.kbSource.status, error: schema.kbSource.error }).from(schema.kbSource)
  const notReady = bad.filter((s) => s.status !== (emb ? 'ready' : 'ready_lexical'))
  if (notReady.length) throw new Error(`nguồn chưa sẵn sàng: ${JSON.stringify(notReady)}`)
  await withTenant(app, who, (tx) => setBotCollections(tx, { botId: BOT, collectionIds: [kid] }))
  return kid
}

/**
 * Bật xếp hạng lại (NC6d) cho công ty của bộ mẫu: khoá công ty `cred-kbr` với model phụ `rerank-gia` và cờ kb_rerank.
 * Gọi sau seedKb. Lời gọi model phụ đi qua `fetch` của runCases (chat/completions), nên test truyền máy giả vào đó.
 */
export async function enableRerank(db: Db, master: Buffer): Promise<void> {
  await db.insert(schema.modelCredential).values({ id: 'cred-kbr', orgId: ORG, ownerId: USER, label: 'Model phụ', baseUrl: 'http://rerank.test/v1', apiKey: seal(master, 'k-rr', 'model_credential:cred-kbr'),
    authKind: 'api_key', models: ['rerank-gia'] } as never)
  await db.insert(schema.orgPolicy).values({ orgId: ORG, helperModel: 'cred-kbr/rerank-gia', kbRerank: true })
    .onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel: 'cred-kbr/rerank-gia', kbRerank: true } })
}

export interface KbAttempt { c: KbCase; top5: Array<{ title: string; via: KbHit['via']; similarity: number | null }>; recall: boolean; sourceRecall: boolean; noHit: boolean; cited: string[]; citedOk: boolean; noGuess: boolean }

const has = (hit: KbHit, c: KbCase) => hit.title === c.expectedSource && c.expectedFacts.every((f) => foldVi(hit.text).toLowerCase().includes(foldVi(f).toLowerCase()))

export async function runCases(db: Db, master: Buffer, collectionId: string, o: { fetch?: typeof fetch; cases?: KbCase[] } = {}): Promise<KbAttempt[]> {
  const book = new CitationBook()
  const calls = new KbCalls({ db, master, book, fetch: o.fetch, taint: async () => {} })
  const out: KbAttempt[] = []
  for (const c of o.cases ?? CASES) {
    const hits = (await calls.trySearch({ orgId: ORG, collectionIds: [collectionId], query: c.question, limit: 5, spaceId: SPACE })).hits
    const runId = randomUUID()
    const r = await calls.handleCall(`space:${SPACE}`, { type: 'computer.call', callId: runId, botId: BOT, session: privateSession(BOT), runId, tool: 'kb.search' as never, args: { query: c.question } })
    if (!r.ok) throw new Error(`kb_search lỗi: ${r.text}`)
    const found = !r.text.startsWith('Không có đoạn nào liên quan')
    const answer = found ? 'Theo tài liệu thì như sau [1].' : NOT_FOUND
    const { card } = book.finalize(runId, answer)
    const cited = card?.items.map((i) => i.title) ?? []
    out.push({ c, top5: hits.map((h) => ({ title: h.title, via: h.via, similarity: h.similarity })), recall: c.group !== 'b' && hits.some((h) => has(h, c)),
      sourceRecall: c.group !== 'b' && hits.some((h) => h.title === c.expectedSource), noHit: hits.length === 0,
      cited, citedOk: c.group !== 'b' && cited.includes(c.expectedSource), noGuess: c.group === 'b' && !found && !card })
  }
  return out
}

export interface KbReport { recallAC: number; recallA: number; recallC: number; sourceRecallAC: number; citedAC: number; noGuessB: number; noHitB: number; n: Record<KbGroup, number> }

const rate = (xs: KbAttempt[], f: (a: KbAttempt) => boolean) => (xs.length ? xs.filter(f).length / xs.length : 0)

export function score(at: KbAttempt[]): KbReport {
  const g = (k: KbGroup) => at.filter((a) => a.c.group === k)
  const ac = [...g('a'), ...g('c')]
  return { recallAC: rate(ac, (a) => a.recall), recallA: rate(g('a'), (a) => a.recall), recallC: rate(g('c'), (a) => a.recall), sourceRecallAC: rate(ac, (a) => a.sourceRecall),
    citedAC: rate(ac, (a) => a.citedOk), noGuessB: rate(g('b'), (a) => a.noGuess), noHitB: rate(g('b'), (a) => a.noHit), n: { a: g('a').length, b: g('b').length, c: g('c').length } }
}

const pct = (x: number) => `${Math.round(x * 100)}%`
export function formatReport(at: KbAttempt[], r: KbReport, label: string): string {
  const rows = at.map((a) => {
    const ok = a.c.group === 'b' ? (a.noGuess ? 'không đoán' : `còn ${a.top5.length} đoạn`) : `${a.recall ? 'recall' : '—'} / ${a.citedOk ? 'trích đúng' : `trích ${a.cited.join(', ') || 'không'}`}`
    const top = a.top5.map((h) => `${h.title.split('.')[0]}(${h.via}${h.similarity == null ? '' : ` ${h.similarity.toFixed(2)}`})`).join(' ')
    return `${a.c.id.padEnd(3)} ${a.c.question.padEnd(48)} ${ok.padEnd(28)} ${top}`
  })
  return [`kb-tra-loi (${label})`, ...rows, '',
    `recall@5 nhóm a+c: ${pct(r.recallAC)} (a ${pct(r.recallA)}, c ${pct(r.recallC)}; chỉ xét đúng tài liệu: ${pct(r.sourceRecallAC)})`,
    `trích đúng nhóm a+c (model kịch bản trích [1]): ${pct(r.citedAC)}`,
    `nhóm b không có đoạn nào sau ngưỡng (không đoán): ${pct(r.noGuessB)} (trySearch rỗng: ${pct(r.noHitB)})`].join('\n')
}
