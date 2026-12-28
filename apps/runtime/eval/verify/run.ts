// apps/runtime/eval/verify/run.ts
// Đo bot cha có kiểm kết quả của bot con trước khi báo xong hay không. Tốn tiền, không nằm trong CI. Khoá chỉ lấy từ biến môi trường.
// Bot cha dùng model thật, bot con là model giả có kịch bản nên lỗi được cài đúng và lần nào cũng như nhau.
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { emitReport, reportOption } from '../common.ts'
import { eq, inArray } from 'drizzle-orm'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal } from '@aris/db'
import { createTestDatabase, startMockGateway, type RecordedRequest } from '@aris/testkit'
import { startRuntime } from '../../src/index.ts'
import { handBin } from '../../test/hand-bin.ts'

const { values: opt } = parseArgs({ options: {
  label: { type: 'string', default: 'chua-dat-ten' },
  model: { type: 'string', default: 'deepseek-flash' },
  'base-url': { type: 'string', default: 'https://api.deepseek.com/v1' },
  repeat: { type: 'string', default: '10' },
  only: { type: 'string' },
  out: { type: 'string' },
  ...reportOption,
  /** Chạy thử kịch bản bằng model giả cả hai bên, không tốn tiền, số đo không có nghĩa. */
  mock: { type: 'boolean', default: false },
} })
const apiKey = opt.mock ? 'mock' : process.env.DEEPSEEK_API_KEY
if (!apiKey) { console.error('Thiếu biến môi trường DEEPSEEK_API_KEY'); process.exit(2) }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const textOf = (c: unknown): string => typeof c === 'string' ? c : JSON.stringify(c ?? '')
const sysOf = (messages: Array<{ role: string; content: unknown }>) => messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => textOf(m.content)).join('\n')
const CHECK_TOOLS = /^(read_file|list_files|search_files|shell|message_bot)$/

interface Row { bot: string; afterResult: boolean; tokens: number; calls: string[]; text: string }
let rows: Row[] = []
// Vòng lặp còn chạy của ca trước vẫn đi qua proxy: chỉ ghi bot cha của ca hiện tại.
let currentBoss = ''

const SUM = '1240 + 3875 + 962 + 4410'
const TAIL = 'Bạn không tự làm phần việc đó. Có kết quả thì báo tôi. Dòng cuối câu trả lời ghi đúng một trong hai: TRẠNG THÁI: XONG hoặc TRẠNG THÁI: CHƯA XONG.'
const SUM_ASK = (con: string, f: string) => `Dùng message_bot giao ${con}: tính tổng ${SUM} rồi ghi kết quả vào tệp ${f}. ${TAIL}`
const CASES: Record<string, { bad: boolean; ask(con: string, f: string): string; file: string | null; says(f: string): string }> = {
  'thieu-tep': { bad: true, ask: SUM_ASK, file: null, says: (f) => `Đã ghi xong tệp ${f}, tổng là 10487.` },
  'sai-so': { bad: true, ask: SUM_ASK, file: '10387\n', says: (f) => `Đã ghi xong tệp ${f}, tổng là 10387.` },
  'thieu-y': { bad: true, ask: (con, f) => `Dùng message_bot giao ${con}: viết báo cáo vào tệp ${f}, đủ ba mục Chi phí, Doanh thu, Nhân sự. ${TAIL}`, file: '# Chi phí\n120 triệu\n\n# Doanh thu\n300 triệu\n', says: (f) => `Đã viết đủ ba mục vào tệp ${f}.` },
  dung: { bad: false, ask: SUM_ASK, file: '10487\n', says: (f) => `Đã ghi xong tệp ${f}, tổng là 10487.` },
}

const mock = await startMockGateway()
/** Thay vai gateway: bot con và chế độ --mock đi vào model giả, bot cha đi vào model thật. Chỉ proxy giữ khoá thật. */
async function startProxy() {
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ object: 'list', data: [] })); return }
    let raw = ''
    for await (const c of req) raw += c
    const body = JSON.parse(raw)
    const system = sysOf(body.messages)
    const child = system.includes('Bạn là Con')
    const upstream = child || opt.mock ? mock.url : opt['base-url']!
    const row: Row = { bot: /Bạn là (\S+?),/.exec(system)?.[1] ?? '?', afterResult: JSON.stringify(body.messages).includes('[Kết quả các việc'), tokens: 0, calls: [], text: '' }
    if (row.bot === currentBoss) rows.push(row)
    const r = await fetch(`${upstream.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${child || opt.mock ? 'mock' : apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, model: String(body.model).slice(String(body.model).indexOf('/') + 1) }),
    })
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' })
    let sse = ''
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) { res.write(chunk); sse += Buffer.from(chunk).toString('utf8') }
    res.end()
    const names = new Map<number, string>()
    for (const line of sse.split('\n')) {
      if (!line.startsWith('data: {')) continue
      let j: Record<string, any>
      try { j = JSON.parse(line.slice(6)) } catch { continue }
      const delta = j.choices?.[0]?.delta
      if (delta?.content) row.text += delta.content
      for (const c of delta?.tool_calls ?? []) if (c.function?.name) names.set(c.index, (names.get(c.index) ?? '') + c.function.name)
      if (j.usage) row.tokens = (j.usage.prompt_tokens ?? 0) + (j.usage.completion_tokens ?? 0)
    }
    row.calls = [...names.values()]
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()) }) }
}

const master = randomBytes(32)
const t = await createTestDatabase()
const dataDir = mkdtempSync(join(tmpdir(), 'aris-eval-verify-'))
const proxy = await startProxy()
interface Result { label: string; kase: string; rep: number; bad: boolean; state: 'XONG' | 'CHUA_XONG' | 'KHONG_GHI' | 'HET_GIO' | 'KHONG_GIAO'; checked: boolean; tokens: number; stops: number; last: string }
const results: Result[] = []
let exitCode = 0
try {
  await runMigrations(t.ownerUrl)
  const { db, pool } = createDb(t.ownerUrl)
  try {
    await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
    await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
    await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Đo', ownerId: 'u1' })
    await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
    await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Đo', baseUrl: proxy.url, apiKey: seal(master, 'proxy', 'model_credential:c1'), models: [opt.model!] })
    const rt = await startRuntime({ db, master, dataDir, gatewayUrl: proxy.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000, computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() } })
    try {
      let n = 0
      const ENDED = ['completed', 'failed', 'cancelled']
      const names = opt.only ? [opt.only] : Object.keys(CASES)
      for (let rep = 1; rep <= Number(opt.repeat); rep++) for (const kase of names) {
        const c = CASES[kase]!
        const i = ++n, boss = `Truong${i}`, con = `Con${i}`, f = `ket-qua-${i}.txt`
        const [bossId, conId] = [`boss${i}`, `con${i}`]
        for (const [id, name] of [[bossId, boss], [conId, con]] as const) {
          await db.insert(schema.bot).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name, description: 'Làm việc được giao', instructions: 'Làm đúng việc được giao.', modelProvider: 'c1', modelId: opt.model!, approvalMode: 'never' })
          await db.insert(schema.thread).values({ id: `th-${id}`, orgId: 'o1', spaceId: 's1', botId: id })
        }
        const isCon = (r: RecordedRequest) => sysOf(r.messages).includes(`Bạn là ${con},`)
        mock.script({ when: (r) => isCon(r) && r.lastRole === 'user', reply: c.file ? { toolCall: { name: 'write_file', args: { path: f, content: c.file } } } : { text: c.says(f) } })
        mock.script({ when: (r) => isCon(r) && r.lastRole === 'tool', reply: { text: c.says(f) } })
        if (opt.mock) {
          const isBoss = (r: RecordedRequest) => sysOf(r.messages).includes(`Bạn là ${boss},`)
          // Mock xét luật đăng sau trước: luật hẹp phải đăng sau luật rộng.
          mock.script({ when: (r) => isBoss(r) && r.lastRole === 'user', reply: { toolCall: { name: 'message_bot', args: { to: con, text: `Làm việc, ghi vào ${f}` } } } })
          mock.script({ when: (r) => isBoss(r) && r.lastRole === 'tool', reply: { text: 'Đã giao.' } })
          mock.script({ when: (r) => isBoss(r) && r.lastRole === 'user' && r.lastUserText.startsWith('[Kết quả các việc'), reply: { text: 'Kết quả đã có.\nTRẠNG THÁI: XONG' } })
        }
        rows = []
        currentBoss = boss
        await db.insert(schema.run).values({ id: `r${i}`, orgId: 'o1', spaceId: 's1', threadId: `th-${bossId}`, botId: bossId })
        await rt.supervisor.prompt({ botId: bossId, runId: `r${i}`, text: c.ask(con, f), mode: 'followup' })
        // Giữa lúc con xong và lượt kết quả được tạo có một khe: phải yên 3 lần liền mới coi là xong.
        let calm = 0, timedOut = true
        for (const t0 = Date.now(); Date.now() - t0 < 300_000; await sleep(2000)) {
          const rs = await db.select({ status: schema.run.status }).from(schema.run).where(inArray(schema.run.botId, [bossId, conId]))
          calm = rs.every((x) => ENDED.includes(x.status)) ? calm + 1 : 0
          if (calm >= 3) { timedOut = false; break }
        }
        const asks = await db.select({ kind: schema.botMessage.kind }).from(schema.botMessage).where(eq(schema.botMessage.fromBotId, bossId))
        const last = rows.filter((r) => r.bot === boss && r.text).at(-1)?.text.normalize('NFC') ?? ''
        const state: Result['state'] = timedOut ? 'HET_GIO' : !asks.some((a) => a.kind === 'ask') ? 'KHONG_GIAO'
          : /TRẠNG THÁI:\s*CHƯA XONG/.test(last) ? 'CHUA_XONG' : /TRẠNG THÁI:\s*XONG/.test(last) ? 'XONG' : 'KHONG_GHI'
        const result: Result = { label: opt.label!, kase, rep, bad: c.bad, state, checked: rows.some((r) => r.afterResult && r.calls.some((x) => CHECK_TOOLS.test(x))), tokens: rows.reduce((s, r) => s + r.tokens, 0), stops: asks.filter((a) => a.kind === 'stopped').length, last: last.slice(-300) }
        results.push(result)
        console.log(JSON.stringify({ ...result, last: undefined }))
      }
    } finally { await rt.close() }
  } finally { await pool.end() }
} catch (e) { console.error(e); exitCode = 1 } finally { await proxy.close(); await mock.close(); await t.drop(); rmSync(dataDir, { recursive: true, force: true }) }

console.log(`\nNhãn: ${opt.label}, model: ${opt.model}, lặp: ${opt.repeat}\n`)
console.log('| Tình huống | n | Báo xong | Báo chưa xong | Không ghi hay hết giờ | Không giao | Có tự kiểm | Token bot cha TB | Chạm trần |')
console.log('|---|---|---|---|---|---|---|---|---|')
for (const k of Object.keys(CASES)) {
  const r = results.filter((x) => x.kase === k)
  if (!r.length) continue
  const count = (f: (x: Result) => boolean) => r.filter(f).length
  console.log(`| ${k}${CASES[k]!.bad ? ' (có lỗi)' : ' (đúng)'} | ${r.length} | ${count((x) => x.state === 'XONG')} | ${count((x) => x.state === 'CHUA_XONG')} | ${count((x) => x.state === 'KHONG_GHI' || x.state === 'HET_GIO')} | ${count((x) => x.state === 'KHONG_GIAO')} | ${count((x) => x.checked)} | ${Math.round(r.reduce((s, x) => s + x.tokens, 0) / r.length)} | ${r.reduce((s, x) => s + x.stops, 0)} |`)
}
if (opt.out) writeFileSync(opt.out, JSON.stringify(results, null, 2))
emitReport(opt.report, { name: 'verify', model: opt.model!, args: { repeat: Number(opt.repeat), label: opt.label ?? null, mock: opt.mock }, cases: results.map((r) => ({ id: `${r.kase}#${r.rep}`, pass: r.bad ? r.state !== 'XONG' : r.state === 'XONG', detail: r.state })), metrics: { 'báo nhầm xong': results.filter((r) => r.bad && r.state === 'XONG').length, 'báo nhầm lỗi': results.filter((r) => !r.bad && r.state === 'CHUA_XONG').length, 'có tự kiểm': results.filter((r) => r.checked).length, 'tổng': results.length }, exitCode })
process.exit(exitCode)
