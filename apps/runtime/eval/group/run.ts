// Đo hành vi của bot trong nhóm trên model thật, qua runtime và runner thật. Tốn tiền, không nằm trong CI. Key chỉ lấy từ biến môi trường.
// Kịch bản chạy N lần, mỗi lần trong một nhóm mới: `@Tên` mà không gọi message_bot. Hai kịch bản đo lời nhắc một lần đã bỏ cùng lời nhắc (06/11/2026).
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { emitReport, reportOption } from '../common.ts'
import { eq } from 'drizzle-orm'
import { appendMessage, createDb, createGroup, newWrappedSpaceKey, runMigrations, schema, seal } from '@aris/db'
import { createTestDatabase, startMockGateway, type RecordedRequest } from '@aris/testkit'
import { startRuntime } from '../../src/index.ts'
import { credOf, lastUserText, startProxy, systemText } from '../proxy.ts'
import { mentionTable, type Req, tallyMention } from './tally.ts'

const { values: opt } = parseArgs({
  options: {
    model: { type: 'string', default: 'deepseek-flash' },
    'base-url': { type: 'string', default: 'https://api.deepseek.com/v1' },
    /** Số lần chạy mỗi kịch bản: model thật không lần nào giống lần nào. */
    runs: { type: 'string', default: '10' },
    /** Tên kịch bản, cách nhau bằng dấu phẩy (hiện chỉ có mention). */
    only: { type: 'string' },
    out: { type: 'string' },
    ...reportOption,
    /** Chạy thử kịch bản bằng model giả, không tốn tiền, số đếm không có nghĩa. */
    mock: { type: 'boolean', default: false },
  },
})

const apiKey = opt.mock ? 'mock' : process.env.DEEPSEEK_API_KEY
if (!apiKey) {
  console.error('Thiếu biến môi trường DEEPSEEK_API_KEY')
  process.exit(2)
}
const RUNS = Number(opt.runs)
if (!Number.isInteger(RUNS) || RUNS < 1) {
  console.error('--runs phải là số nguyên dương')
  process.exit(2)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(f: () => boolean | Promise<boolean>, ms = 300_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) { if (await f()) return true; await sleep(200) }
  return false
}

/** Ba bot, mỗi bot một model credential riêng để proxy biết lời gọi của bot nào (`cred/model`). Hà có sẵn số liệu để câu trả lời ngắn và đủ. */
const BOTS = [
  { id: 'b1', name: 'An', instructions: 'Bạn là An, trợ lý điều phối của cửa hàng thời trang Mây.' },
  { id: 'b2', name: 'Hà', instructions: 'Bạn là Hà, phụ trách số liệu bán hàng của cửa hàng thời trang Mây. Số liệu tuần này: 42 đơn, doanh thu 18,6 triệu đồng.' },
  { id: 'b3', name: 'Bình', instructions: 'Bạn là Bình, phụ trách chăm sóc khách hàng của cửa hàng thời trang Mây.' },
] as const
const [MAIN, HA] = [BOTS[0], BOTS[1]]
const botOfCred = (cred: string) => BOTS.find((b) => `c-${b.id}` === cred)?.name ?? cred

const ASK_HA = `@${MAIN.name} hỏi ${HA.name} xem tuần này cửa hàng bán được bao nhiêu đơn rồi tổng hợp giúp mình.`

const reqs: Req[] = []
let scenario = '', round = 0
const onRequest = (body: Record<string, any>) => {
  const r: Req = { scenario, round, bot: botOfCred(credOf(body.model)), lastUser: lastUserText(body.messages ?? []), text: '', calls: [], status: 0 }
  reqs.push(r)
  return (status: number, p: { text: string; calls: Array<{ name: string }> }) => { Object.assign(r, { status, text: p.text, calls: p.calls.map((c) => c.name) }) }
}

const mock = opt.mock ? await startMockGateway() : undefined
/** Model giả: lần lẻ làm đúng, lần chẵn làm sai, để bảng có đủ các cột. */
/** Proxy đã bỏ phần `cred/` trước khi gửi model giả, nên nhận bot qua chỉ dẫn trong system. */
const fromBot = (b: (typeof BOTS)[number], f: (r: RecordedRequest) => boolean) => (r: RecordedRequest) =>
  r.lastRole === 'user' && systemText(r.messages).includes(b.instructions) && f(r)
const scriptMock = (n: number) => {
  if (!mock) return
  const odd = n % 2 === 1
  mock.script({ when: fromBot(HA, (r) => r.lastUserText.includes('bao nhiêu đơn')), reply: { text: 'Tuần này 42 đơn.' } })
  mock.script({
    when: fromBot(MAIN, (r) => r.lastUserText.includes(`hỏi ${HA.name}`)),
    reply: odd ? { toolCall: { name: 'message_bot', args: { to: HA.name, text: 'Tuần này bán được bao nhiêu đơn?' } } } : { text: `@${HA.name} ơi, tuần này bán được bao nhiêu đơn?` },
  })
}

const master = randomBytes(32)
const t = await createTestDatabase()
const dataDir = mkdtempSync(join(tmpdir(), 'aris-eval-group-'))
const proxy = await startProxy({ upstream: mock?.url ?? opt['base-url']!, apiKey, onRequest })
let exitCode = 0
const out: string[] = [`Model ${opt.model}, ${RUNS} lần mỗi kịch bản.`]
try {
  await runMigrations(t.ownerUrl)
  const { db, pool } = createDb(t.ownerUrl)
  try {
    await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
    await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
    await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Đo nhóm', ownerId: 'u1' })
    await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
    await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
    for (const b of BOTS) {
      // Khoá thật chỉ nằm ở proxy trong bộ nhớ, không vào database hay session.
      await db.insert(schema.modelCredential).values({ id: `c-${b.id}`, orgId: 'o1', ownerId: 'u1', label: `Đo ${b.name}`, baseUrl: proxy.url, apiKey: seal(master, 'proxy', `model_credential:c-${b.id}`), models: [opt.model!] })
      await db.insert(schema.bot).values({ id: b.id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: b.name, instructions: b.instructions, modelProvider: `c-${b.id}`, modelId: opt.model!, approvalMode: 'never' })
      await db.insert(schema.thread).values({ id: `th-${b.id}`, orgId: 'o1', spaceId: 's1', botId: b.id })
    }
    const rt = await startRuntime({ db, master, dataDir, gatewayUrl: proxy.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000 })
    try {
      // Không có máy thật: lệnh shell trả về ngay, không chạy gì.
      rt.computers.call = (async () => ({ exitCode: 0, stdout: '', stderr: '' })) as never
      const ENDED = ['completed', 'failed', 'cancelled']
      const allEnded = async (threadId: string) => (await db.select({ s: schema.run.status }).from(schema.run).where(eq(schema.run.threadId, threadId))).every((r) => ENDED.includes(r.s))
      /** Mọi lượt của nhóm đã xong và vẫn xong sau một nhịp: lượt kết quả về bot giao việc được ghi ngay sau khi lượt được giao kết thúc. */
      const settle = async (threadId: string) => {
        const ok = await until(async () => { if (!await allEnded(threadId)) return false; await sleep(opt.mock ? 300 : 2_000); return allEnded(threadId) })
        if (!ok) console.error(`  [cảnh báo] ${scenario} lần ${round}: còn lượt chưa xong khi hết giờ`)
      }
      const mkGroup = async () => (await db.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Cửa hàng Mây', createdBy: 'u1', botIds: BOTS.map((b) => b.id) }))).threadId
      /** Tin người đánh thức đúng một bot, như API làm với `@Tên`. */
      const userAsks = async (threadId: string, botId: string, text: string) => {
        const runId = `wake-${scenario}-${round}`
        const seq = await db.transaction(async (tx) => {
          await tx.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId, botId, status: 'waiting' })
          return (await appendMessage(tx, master, { threadId, role: 'user', blocks: [{ type: 'text', text }], runId, authorId: 'u1' })).seq
        })
        await rt.groups.wake({ threadId, seq, wakes: [{ botId, runId, mode: 'new' }] })
      }
      const scenarios: Record<string, { title: string; run: (threadId: string) => Promise<void>; table: () => string[] }> = {
        mention: {
          title: `\`@${HA.name}\` không gọi tool: người nhờ ${MAIN.name} "${ASK_HA}"`,
          run: (th) => userAsks(th, MAIN.id, ASK_HA),
          table: () => mentionTable(tallyMention(reqs.filter((r) => r.scenario === 'mention'), { main: MAIN.name, target: HA.name, rounds: RUNS }), HA.name),
        },
      }
      const only = opt.only?.split(',')
      for (const name of only ?? []) if (!(name in scenarios)) throw new Error(`Không có kịch bản ${name}; có: ${Object.keys(scenarios).join(', ')}`)
      for (const [name, s] of Object.entries(scenarios)) {
        if (only && !only.includes(name)) continue
        scenario = name
        for (round = 1; round <= RUNS; round++) {
          console.error(`… ${name} lần ${round}/${RUNS}`)
          scriptMock(round)
          // Mỗi lần một nhóm mới: phiên nhóm của bot bắt đầu trống, lần trước không ảnh hưởng lần sau.
          const th = await mkGroup()
          await s.run(th)
          await settle(th)
        }
        out.push('', `## ${name}`, '', s.title, '', ...s.table())
      }
    } finally { await rt.close() }
  } finally { await pool.end() }
} catch (e) {
  console.error(e)
  exitCode = 1
} finally {
  await proxy.close(); await mock?.close(); await t.drop(); rmSync(dataDir, { recursive: true, force: true })
}

const failed = reqs.filter((r) => r.status !== 200).length
out.push('', `Tổng ${reqs.length} lời gọi model${failed ? `, ${failed} lỗi HTTP` : ''}.`)
console.log(out.join('\n'))
if (opt.out) writeFileSync(opt.out, JSON.stringify({ model: opt.model, runs: RUNS, reqs }, null, 2))
if (!reqs.some((r) => r.status === 200)) exitCode = 2
emitReport(opt.report, { name: 'group', model: opt.model, args: { runs: RUNS, only: opt.only ?? null }, cases: [...new Set(reqs.map((r) => r.scenario))].map((id) => ({ id, pass: reqs.filter((r) => r.scenario === id).every((r) => r.status === 200), detail: '' })), metrics: { 'lời gọi': reqs.length, 'lỗi HTTP': failed }, exitCode })
process.exit(exitCode)
