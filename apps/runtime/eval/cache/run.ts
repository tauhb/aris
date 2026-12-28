// Đo tỉ lệ trúng cache của bot trên model thật, qua runtime và runner thật. Tốn tiền, không nằm trong CI. Key chỉ lấy từ biến môi trường.
// Test `test/cache-prefix.e2e.test.ts` khoá request gửi đi không đổi; script này đo model có thật sự trúng cache với request đó không.
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { emitReport, reportOption } from '../common.ts'
import { eq } from 'drizzle-orm'
import { appendMessage, createDb, createGroup, newWrappedSpaceKey, runMigrations, saveSkill, schema, seal, writeMemory } from '@aris/db'
import { createTestDatabase, startMockGateway, type RecordedRequest } from '@aris/testkit'
import { startRuntime } from '../../src/index.ts'
import { privateSession } from '../../src/session-key.ts'
import { type Parsed, startProxy, systemText } from '../proxy.ts'

const { values: opt } = parseArgs({
  options: {
    model: { type: 'string', default: 'deepseek-flash' },
    'base-url': { type: 'string', default: 'https://api.deepseek.com/v1' },
    /** Chờ giữa hai lượt: cache của DeepSeek cần vài giây mới dùng được. */
    gap: { type: 'string', default: '10000' },
    only: { type: 'string' },
    /** Lặp lại các tình huống: model thật không lần nào giống lần nào. */
    repeat: { type: 'string', default: '1' },
    out: { type: 'string' },
    ...reportOption,
    /** Chạy thử kịch bản bằng model giả, không tốn tiền, số cache luôn là 0. */
    mock: { type: 'boolean', default: false },
  },
})

const apiKey = opt.mock ? 'mock' : process.env.DEEPSEEK_API_KEY
if (!apiKey) {
  console.error('Thiếu biến môi trường DEEPSEEK_API_KEY')
  process.exit(2)
}
const gap = opt.mock ? 0 : Number(opt.gap)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(f: () => boolean | Promise<boolean>, ms = 180_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) { if (await f()) return true; await sleep(200) }
  return false
}
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v) ?? '').digest('hex').slice(0, 8)

interface Row { scenario: string; step: string; /** Bot gửi lời gọi, đọc từ chỉ dẫn gốc: các bot trong nhóm chạy song song. */ bot: string; hit: number; miss: number; output: number; system: string; tools: string; status: number; calls: string[]; text: string }
const rows: Row[] = []
/** Hash → danh sách tool đầy đủ, để so khi hash đổi. */
const toolSets = new Map<string, unknown>()
let scenario = '', step = ''

/** Proxy đo: ghi một hàng cho mỗi lời gọi model, gắn với tình huống và bước đang chạy. */
const onRequest = (body: Record<string, any>) => {
  const n = /của bot (\d+)\./.exec(systemText(body.messages))?.[1]
  const row: Row = { scenario, step, bot: n ? `Do${n}` : '', hit: 0, miss: 0, output: 0, system: sha(body.messages.filter((m: { role: string }) => m.role === 'system' || m.role === 'developer')), tools: sha(body.tools), status: 0, calls: [], text: '' }
  rows.push(row)
  toolSets.set(row.tools, body.tools)
  return (status: number, p: Parsed) => {
    Object.assign(row, { status, hit: p.hit, miss: p.miss, output: p.output, text: p.text.slice(0, 200), calls: p.calls.map((c) => `${c.name} ${c.args.slice(0, 200)}`) })
  }
}

const OK = 'Không cần làm gì và không gọi tool. Trả lời đúng một chữ: ok.'
const nonce = randomBytes(6).toString('hex')
/** Lịch sử nền khoảng 10.000 token, khác nhau mỗi lần chạy: đủ lớn để thấy lịch sử có trúng cache hay không, và không trúng nhờ lần chạy trước. */
const padding = (n: number) => Array.from({ length: 450 },(_, i) => `Dòng nền ${nonce} ${n} số ${i}: dữ liệu tham khảo, không cần xử lý.`).join('\n')

const mock = opt.mock ? await startMockGateway() : undefined
const said = (s: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === s
const SHELL = 'Gọi tool shell đúng một lần với command là: echo do-cache. Xong trả lời ok.'
const GOAL = (o: string) => `Gọi tool create_goal đúng một lần với objective là "${o}" và max_goal_rounds là 1. Xong trả lời ok.`
mock?.script({ when: said(SHELL), reply: { toolCall: { name: 'shell', args: { command: 'echo do-cache' } } } })

const master = randomBytes(32)
const t = await createTestDatabase()
const dataDir = mkdtempSync(join(tmpdir(), 'aris-eval-cache-'))
const proxy = await startProxy({ upstream: mock?.url ?? opt['base-url']!, apiKey, onRequest })
let exitCode = 0
try {
  await runMigrations(t.ownerUrl)
  const { db, pool } = createDb(t.ownerUrl)
  try {
    await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
    await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
    await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Đo cache', ownerId: 'u1' })
    await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
    await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
    // Khoá thật chỉ nằm ở proxy trong bộ nhớ, không vào database hay session.
    await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Đo', baseUrl: proxy.url, apiKey: seal(master, 'proxy', 'model_credential:c1'), models: [opt.model!] })
    const rt = await startRuntime({ db, master, dataDir, gatewayUrl: proxy.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000 })
    try {
      // Không có máy thật: lệnh shell trả về ngay, không chạy gì.
      rt.computers.call = (async () => ({ exitCode: 0, stdout: 'do-cache', stderr: '' })) as never
      const cards: Array<Record<string, any>> = []
      const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
      const seen = new Set<string>()
      const onCard = (card: Record<string, any>) => {
        cards.push(card)
        // Tự duyệt để lượt chạy tiếp: chỉ có máy giả nên không có tác dụng thật.
        if (card.kind === 'tool-approval' && card.state === 'waiting' && !seen.has(card.id)) {
          seen.add(card.id)
          setTimeout(() => { void rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'once' }) }, 200)
        }
      }
      rt.projector.postCard = (async (bt, r, card) => { onCard(card); return post(bt, r, card) }) as typeof rt.projector.postCard
      rt.projector.updateCard = (async (m, card) => { onCard(card); return upd(m, card) }) as typeof rt.projector.updateCard

      let n = 0, runs = 0
      const mkBot = async () => {
        const id = `b${++n}`
        await db.insert(schema.bot).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `Do${n}`, instructions: `Chỉ dẫn gốc ${nonce} của bot ${n}.`, modelProvider: 'c1', modelId: opt.model! })
        await db.insert(schema.thread).values({ id: `th-${id}`, orgId: 'o1', spaceId: 's1', botId: id })
        return id
      }
      const turn = async (botId: string, label: string, text: string, wait: () => boolean | Promise<boolean> = () => true) => {
        step = label
        const id = `r${++runs}`
        await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: `th-${botId}`, botId })
        await rt.supervisor.prompt({ botId: privateSession(botId), runId: id, text, mode: 'followup' })
        const done = await until(async () => ['completed', 'failed', 'cancelled'].includes((await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status ?? ''))
        if (!done || !await wait()) console.error(`  [cảnh báo] ${scenario}/${label}: chưa xong khi hết giờ`)
        await sleep(gap)
      }
      const ENDED = ['completed', 'failed', 'cancelled']
      const nameOf = (botId: string) => `Do${botId.slice(1)}`
      const mkGroup = async (botIds: string[]) => (await db.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: `Đo cache ${nonce}`, createdBy: 'u1', botIds }))).threadId
      /** Một tin người trong nhóm đánh thức các bot cùng lúc, như API làm với `@Tên` hay `@everyone`; chờ mọi lượt của thread kết thúc. */
      const groupTurn = async (threadId: string, botIds: string[], label: string, text: string) => {
        step = label
        const ids = botIds.map(() => `r${++runs}`)
        const seq = await db.transaction(async (tx) => {
          for (const [i, botId] of botIds.entries()) await tx.insert(schema.run).values({ id: ids[i]!, orgId: 'o1', spaceId: 's1', threadId, botId, status: 'waiting' })
          return (await appendMessage(tx, master, { threadId, role: 'user', blocks: [{ type: 'text', text }], runId: ids[0], authorId: 'u1' })).seq
        })
        await rt.groups.wake({ threadId, seq, wakes: botIds.map((botId, i) => ({ botId, runId: ids[i]!, mode: 'new' as const })) })
        const done = await until(async () => (await db.select({ s: schema.run.status }).from(schema.run).where(eq(schema.run.threadId, threadId))).every((r) => ENDED.includes(r.s)))
        if (!done) console.error(`  [cảnh báo] ${scenario}/${label}: chưa xong khi hết giờ`)
        await sleep(gap)
      }
      /** Hai lượt mở đầu: lượt đầu dựng cache cho lịch sử nền, lượt sau là mốc so sánh. */
      const warm = async (botId: string) => {
        await turn(botId, 'lượt đầu', `${padding(n)}\n\n${OK}`)
        await turn(botId, 'lượt mốc', OK)
      }

      const scenarios: Record<string, () => Promise<void>> = {
        'liên tiếp': async () => {
          const b = await mkBot()
          await warm(b)
          for (let i = 3; i <= 6; i++) await turn(b, `lượt ${i}`, OK)
        },
        memory: async () => {
          const b = await mkBot()
          await warm(b)
          await db.transaction((tx) => writeMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: b, userId: 'u1', by: 'user:u1', change: () => [{ id: 'do01', text: 'Giao hàng vào thứ Sáu' }] }))
          rt.supervisor.memoryChanged('s1', b)
          await turn(b, 'sau đổi memory', OK)
          await turn(b, 'lượt kế', OK)
        },
        'chỉ dẫn': async () => {
          const b = await mkBot()
          await warm(b)
          await db.update(schema.bot).set({ instructions: `Chỉ dẫn mới ${nonce}.` }).where(eq(schema.bot.id, b))
          await rt.supervisor.botUpdated(b)
          await turn(b, 'sau đổi chỉ dẫn', OK)
          await turn(b, 'lượt kế', OK)
        },
        'module-toggle': async () => {
          const b = await mkBot()
          await warm(b)
          await db.insert(schema.botModule).values({ botId: b, orgId: 'o1', spaceId: 's1', moduleKey: 'tables', enabled: false })
          rt.modules.invalidate('o1')
          await rt.supervisor.modulesChanged('o1', b)
          await turn(b, 'sau tắt module', OK)
          await turn(b, 'lượt kế', OK)
        },
        skill: async () => {
          const b = await mkBot()
          await warm(b)
          await db.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: `do-${nonce}`, description: 'Skill thử để đo cache', body: 'Các bước', source: 'manual' }))
          rt.supervisor.skillsChanged('s1')
          await turn(b, 'sau lưu skill', OK)
          await turn(b, 'lượt kế', OK)
        },
        'lời nhắc': async () => {
          const b = await mkBot()
          await warm(b)
          await rt.supervisor.inject(privateSession(b), 'Ghi chú của runtime: không có gì cần làm.')
          await turn(b, 'sau lời nhắc', OK)
          await turn(b, 'lượt kế', OK)
        },
        'thẻ duyệt': async () => {
          const b = await mkBot()
          await warm(b)
          await turn(b, 'có thẻ duyệt', SHELL)
          await turn(b, 'lượt kế', OK)
        },
        goal: async () => {
          const b = await mkBot()
          await warm(b)
          const objective = `Đo cache ${nonce} ${b}: trả lời ok là xong`
          mock?.script({ when: said(GOAL(objective)), reply: { toolCall: { name: 'create_goal', args: { objective, max_goal_rounds: 1 } } } })
          await turn(b, 'đặt goal', GOAL(objective), () => until(() => cards.some((c) => c.kind === 'goal' && c.objective === objective && c.state !== 'running'), 120_000))
          await turn(b, 'lượt kế', OK)
        },
        'runner khởi động lại': async () => {
          const b = await mkBot()
          await warm(b)
          process.kill(rt.supervisor.runnerOf('s1')!.pid, 'SIGKILL')
          await until(() => rt.supervisor.runnerOf('s1') === undefined, 30_000)
          await turn(b, 'sau khởi động lại', OK)
          await turn(b, 'lượt kế', OK)
        },
        // Bot đã có phiên riêng vào nhóm: lượt đầu trong nhóm dùng lại được bao nhiêu phần đầu của phiên riêng.
        'group-warm': async () => {
          const b = await mkBot()
          const other = await mkBot()
          await turn(b, 'lượt riêng', OK)
          const th = await mkGroup([b, other])
          await groupTurn(th, [b], 'lượt đầu trong nhóm', `@${nameOf(b)} ${OK}`)
          await groupTurn(th, [b], 'lượt kế trong nhóm', `@${nameOf(b)} ${OK}`)
        },
        // Ba bot chưa có phiên nào, `@everyone` một lần: ba request gửi cùng lúc, mỗi bot một system riêng.
        'group-cold': async () => {
          const ids = [await mkBot(), await mkBot(), await mkBot()]
          const th = await mkGroup(ids)
          await groupTurn(th, ids, 'lượt đầu (@everyone)', `@everyone ${OK}`)
          await groupTurn(th, ids, 'lượt kế (@everyone)', `@everyone ${OK}`)
        },
      }
      const only = opt.only?.split(',')
      for (let i = 1; i <= Number(opt.repeat); i++) {
        for (const [name, run] of Object.entries(scenarios)) {
          if (only && !only.includes(name)) continue
          scenario = Number(opt.repeat) > 1 ? `${name} #${i}` : name
          console.error(`… ${scenario}`)
          await run()
        }
      }
    } finally { await rt.close() }
  } finally { await pool.end() }
} catch (e) {
  console.error(e)
  exitCode = 1
} finally {
  await proxy.close(); await mock?.close(); await t.drop(); rmSync(dataDir, { recursive: true, force: true })
}

const pct = (r: Pick<Row, 'hit' | 'miss'>) => (r.hit + r.miss ? `${((100 * r.hit) / (r.hit + r.miss)).toFixed(1)}%` : '—')
const lines = [`Model ${opt.model}, chờ ${gap} ms giữa các lượt.`, '', '| Tình huống | Bước | Bot | Trúng | Không trúng | Tỉ lệ | System | Tool | Gọi |', '|---|---|---|---:|---:|---:|---|---|---|']
for (const r of rows) lines.push(`| ${r.scenario} | ${r.step}${r.status === 200 ? '' : ` (HTTP ${r.status})`} | ${r.bot} | ${r.hit} | ${r.miss} | ${pct(r)} | ${r.system} | ${r.tools} |${r.calls.length ? ` ${r.calls.map((c) => c.split(' ')[0]).join(', ')}` : ''}`)
const sum = rows.reduce((s, r) => ({ hit: s.hit + r.hit, miss: s.miss + r.miss, output: s.output + r.output }), { hit: 0, miss: 0, output: 0 })
lines.push('', `Tổng ${rows.length} lời gọi: ${sum.hit} token trúng cache, ${sum.miss} không trúng, ${sum.output} đầu ra.`)
// Danh sách tool đổi là vỡ cache: in đúng tool nào đổi so với danh sách đầu tiên.
type Tool = { function: { name: string } }
const [firstSet, ...otherSets] = [...toolSets.entries()] as Array<[string, Tool[]]>
for (const [hash, tools] of otherSets) {
  const same = (a: Tool, list: Tool[]) => list.some((b) => JSON.stringify(a) === JSON.stringify(b))
  const changed = [...firstSet![1].filter((x) => !same(x, tools)), ...tools.filter((x) => !same(x, firstSet![1]))].map((x) => x.function.name)
  lines.push(`Danh sách tool ${hash} khác ${firstSet![0]} ở: ${[...new Set(changed)].join(', ') || '(chỉ khác thứ tự)'}.`)
}
console.log(lines.join('\n'))
if (opt.out) writeFileSync(opt.out, JSON.stringify({ model: opt.model, gap, rows, sum, toolSets: Object.fromEntries(toolSets) }, null, 2))
if (!rows.some((r) => r.status === 200)) exitCode = 2
emitReport(opt.report, { name: 'cache', model: opt.model, args: { gap, only: opt.only ?? null }, cases: [...new Set(rows.map((r) => r.scenario))].map((id) => ({ id, pass: rows.filter((r) => r.scenario === id).every((r) => r.status === 200), detail: pct(rows.filter((r) => r.scenario === id).reduce((a, r) => ({ hit: a.hit + r.hit, miss: a.miss + r.miss }), { hit: 0, miss: 0 })) })), metrics: { 'trúng': sum.hit, 'không trúng': sum.miss, 'đầu ra': sum.output, 'lời gọi': rows.length }, exitCode })
process.exit(exitCode)
