import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:https'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, listComputerEvents, listEvents, listMessages, newWrappedSpaceKey, open, putSecret, runMigrations, schema, seal, unwrapSpaceKey, writeMemory, type Db } from '@aris/db'
import { REDACT_TEST_OFF } from '../src/secrets/redact.ts'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { sessionText } from './helpers/session-text.ts'
import { privateSession } from '../src/session-key.ts'

/**
 * Chạy đủ mọi đường bí mật với runner dsh thật và model giả, rồi quét mọi nơi có thể lưu hoặc gửi đi.
 * Giá trị có `/+=` để dạng URL-encoded khác dạng thường. Chỉ in số lượng và tên nguồn, không in giá trị.
 */
const master = randomBytes(32)
const mk = () => `LEAK-${randomUUID()}/+=`
const V = { token: mk(), pass: mk(), env: mk(), tmp: mk(), saved: mk(), mem: mk() }
const PROBE = mk()
/**
 * NC3 phần D: một khoá giả cho mỗi mẫu tiền tố, ghép lúc chạy. `shift` đổi bảng chữ để bộ khoá rải vào tool khác bộ khoá model tự viết.
 * Không có `/+=` nên chỉ quét dạng thường (bộ che tiền tố không che base64 của khoá lạ, theo spec).
 */
function fakeKeys(shift: number): Record<string, string> {
  const r = (n: number, abc = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') => Array.from({ length: n }, (_, i) => abc[(i * 7 + shift) % abc.length]).join('')
  const hex = (n: number) => r(n, '0123456789abcdef')
  return {
    anthropic: `sk-ant-api03-${r(40)}`, openai: `sk-proj-${r(48)}`, deepseek: `sk-${r(32)}`, openrouter: `sk-or-v1-${hex(64)}`, stripe: `sk_live_${r(24)}`, 'stripe-wh': `whsec_${r(32)}`,
    xai: `xai-${r(48)}`, groq: `gsk_${r(48)}`, hf: `hf_${r(34)}`, github: `ghp_${r(36)}`, 'github-pat': `github_pat_${r(60)}`, gitlab: `glpat-${r(20)}`, slack: `xoxb-${r(30)}`,
    'slack-app': `xapp-1-${r(30)}`, aws: `AKIA${r(16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')}`, google: `AIza${r(35)}`, 'google-oauth': `ya29.${r(40)}`, npm: `npm_${r(36)}`,
    sendgrid: `SG.${r(22)}.${r(43)}`, telegram: `123456789:AA${r(33)}`, jwt: `eyJ${r(20)}.eyJ${r(30)}.${r(30)}`,
    pem: `-----BEGIN RSA PRIVATE KEY-----\n${r(64)}\n${r(64)}\n-----END RSA PRIVATE KEY-----`,
  }
}
const TOOL_KEYS = fakeKeys(0), REPLY_KEYS = fakeKeys(5)
/** Lệnh shell in khoá mà tham số không chứa khoá nguyên vẹn: cắt đôi bằng nháy ở ký tự thứ hai (tiền tố bị vỡ). */
const shellPrint = (keys: Record<string, string>) => `printf '%s\\n' ${Object.values(keys).map((k) => `'${k.slice(0, 2)}''${k.slice(2)}'`).join(' ')}`
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway, dataDir: string
let server: Server, port: number, origin: string
let page: HttpServer, pagePort = 0
/** Ca khoá lạ: lượt nhiễm sau read_file nên web_fetch có thẻ hỏi; người bấm cho phép. */
let approveAll = false
const cards: unknown[] = []
const logs: string[] = []
const judged: string[] = []
let runnerLogs = ''

const b64 = (s: string) => Buffer.from(s).toString('base64')
/** Ba dạng: thường, base64 (cả phần đầu ổn định khi có ký tự theo sau như `echo $X | base64`), URL-encoded. */
function forms(v: string): Array<[string, string]> {
  const buf = Buffer.from(v)
  return [['thường', v], ['base64', b64(v)], ['base64-đầu', buf.subarray(0, buf.length - (buf.length % 3)).toString('base64')],
    ['base64url', buf.toString('base64url')], ['url', encodeURIComponent(v)]]
}
function find(sources: Record<string, string>, values: Record<string, string>): string[] {
  const out: string[] = []
  for (const [src, text] of Object.entries(sources)) {
    for (const [name, v] of Object.entries(values)) for (const [form, f] of forms(v)) if (text.includes(f)) out.push(`${src}: ${name} (${form})`)
  }
  return [...new Set(out)]
}


async function sources(): Promise<Record<string, string>> {
  // Lấy log runner rồi dừng runner để dsh ghi hết session xuống đĩa.
  const live = (rt.supervisor as unknown as { live: Map<string, { proc: { logs(): string } }> }).live
  runnerLogs += [...live.values()].map((l) => l.proc.logs()).join('\n')
  // Không dùng stopAll: tắt hẳn thì supervisor không mở runner cho các test sau.
  await rt.supervisor.restartRunners('o1')
  const ev = await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0, limit: 1000 }))
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1' }))
  const ce = await db.transaction((tx) => listComputerEvents(tx, master, { botId: 'b1', limit: 1000 }))
  const [k] = await db.select().from(schema.spaceKey).where(eq(schema.spaceKey.spaceId, 's1'))
  const key = unwrapSpaceKey(master, k.wrappedKey, 's1')
  const ad = await db.select().from(schema.approvalDecision)
  const decisions = ad.map((d) => { const a = `approval_decision:${d.id}:${d.spaceId}`; return { tool: d.tool, summary: open(key, d.summary, a), reason: d.reason && open(key, d.reason, a) } })
  const tables = (await db.execute(sql`select tablename from pg_tables where schemaname = 'public'`)).rows.map((r) => String(r.tablename))
  let raw = ''
  for (const tb of tables) raw += JSON.stringify((await db.execute(sql.raw(`select row_to_json(x)::text as j from "${tb}" x`))).rows)
  return {
    'session dsh': sessionText(join(dataDir, 'runners')),
    'log runner': runnerLogs,
    'log runtime': logs.join('\n'),
    'gửi model': JSON.stringify(mock.requests),
    'gửi approval model': judged.join('\n'),
    'thẻ': JSON.stringify(cards),
    event: JSON.stringify(ev),
    'message (bot)': JSON.stringify(msgs.filter((m) => m.role !== 'user')),
    computer_event: JSON.stringify(ce),
    approval_decision: JSON.stringify(decisions),
    'DB thô': raw,
  }
}

async function waitRun(id: string, status = 'completed', ms = 90_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, id))
    if (r?.status === status) return r
    await new Promise((x) => setTimeout(x, 100))
  }
  throw new Error(`run ${id} không đạt ${status}`)
}
const until = async (f: () => unknown, ms = 30_000) => {
  const t0 = Date.now()
  while (!f()) { if (Date.now() - t0 > ms) throw new Error('hết giờ chờ'); await new Promise((r) => setTimeout(r, 50)) }
}
const prompt = async (id: string, text: string) => {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await db.transaction((tx) => appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text }], runId: id, authorId: 'u1' }))
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode: 'followup' })
}
const waitingCard = (from: number) => cards.slice(from).find((c) => (c as { kind?: string; state?: string }).kind === 'secret-request' && (c as { state?: string }).state === 'waiting') as { id: string } | undefined

function selfSigned(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), 'aris-tls-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=api.test.vn',
    '-addext', 'subjectAltName=DNS:api.test.vn', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' })
  return { key: readFileSync(join(dir, 'k.pem'), 'utf8'), cert: readFileSync(join(dir, 'c.pem'), 'utf8') }
}

/** Approval model giả: ghi lại lời gửi và trả lý do nhắc lại tin người dùng (model xấu nhất có thể). */
const approvalFetch = (async (_url: string, init: RequestInit) => {
  const body = String(init.body)
  judged.push(body)
  const user = (JSON.parse(body) as { messages: Array<{ content: string }> }).messages[1].content
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ decision: 'allow', reason: `thấy: ${user.slice(-400)}` }) } }] }), { headers: { 'content-type': 'application/json' } })
}) as unknown as typeof fetch

beforeAll(async () => {
  for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const orig = console[k].bind(console)
    vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(a.map((x) => (x instanceof Error ? `${x.message}\n${x.stack}` : String(x))).join(' ')); orig(...a) })
  }
  const tls = selfSigned()
  // Server thử trả lại chính header nhận được, cả base64 và URL-encoded của giá trị.
  server = createServer(tls, (req, res) => {
    const tok = String(req.headers.authorization ?? '').replace(/^Bearer /, '')
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ youSent: req.headers, b64: b64(tok), url: encodeURIComponent(tok) }))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  port = (server.address() as AddressInfo).port
  origin = `https://api.test.vn:${port}`
  // Trang web giả có khoá lạ (web_fetch).
  page = createHttpServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); res.end(`Trang có khoá:\n${Object.values(TOOL_KEYS).join('\n')}\n`) })
  await new Promise<void>((r) => page.listen(0, '127.0.0.1', () => r()))
  pagePort = (page.address() as AddressInfo).port

  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
  const lastTool = (r: RecordedRequest) => r.lastRole === 'tool' ? JSON.stringify(r.messages.at(-1)?.content ?? '') : ''
  mock.script({ when: said('xin token tạm'), reply: { toolCall: { name: 'request_secret', args: { name: 'api/tam', kind: 'bearer', origins: [origin], reason: 'gọi API' } } } })
  mock.script({ when: (r) => lastTool(r).includes('api/tam'), reply: { toolCall: { name: 'secret_request', args: { secret: 'api/tam', url: `${origin}/echo` } } } })
  mock.script({ when: said('xin env lưu'), reply: { toolCall: { name: 'request_secret', args: { name: 'api/env2', kind: 'env', envName: 'KEY2', reason: 'chạy script' } } } })
  mock.script({ when: (r) => lastTool(r).includes('api/env2'), reply: { toolCall: { name: 'shell', args: { command: 'echo "$KEY2"; printf %s "$KEY2" | base64', secrets: ['api/env2'] } } } })
  mock.script({ when: said('gọi api'), reply: { toolCall: { name: 'secret_request', args: { secret: 'api/token', url: `${origin}/echo`, method: 'POST', body: '{}' } } } })
  mock.script({ when: said('chạy env'), reply: { toolCall: { name: 'shell', args: { command: 'echo $X; echo $X | base64; printf %s "$X" | base64', secrets: ['api/env'] } } } })
  mock.script({ when: said('điền mật khẩu'), reply: { toolCall: { name: 'fill_secret', args: { name: 'web/login' } } } })
  // NC3 phần D: khoá lạ trong kết quả shell, read_file, trang web_fetch giả; rồi model tự viết khoá vào câu trả lời.
  const toolsSince = (r: RecordedRequest) => { const i = r.messages.map((m) => m.role).lastIndexOf('user'); return r.messages.slice(i + 1).filter((m) => m.role === 'tool').length }
  const keyTurn = (n: number) => (r: RecordedRequest) => r.lastUserText === 'rải khoá' && (n === 0 ? r.lastRole === 'user' : r.lastRole === 'tool' && toolsSince(r) === n)
  mock.script({ when: keyTurn(0), reply: { toolCall: { name: 'shell', args: { command: `${shellPrint(TOOL_KEYS)} | tee khoa-la.txt` } } } })
  mock.script({ when: keyTurn(1), reply: { toolCall: { name: 'read_file', args: { path: 'khoa-la.txt' } } } })
  mock.script({ when: keyTurn(2), reply: { toolCall: { name: 'web_fetch', args: { url: `http://trang.test.vn:${pagePort}/khoa` } } } })
  mock.script({ when: keyTurn(3), reply: { text: `Đây là các khoá:\n${Object.values(REPLY_KEYS).join('\n')}\nhết.` } })

  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'auto' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.transaction(async (tx) => {
    await putSecret(tx, master, { spaceId: 's1', name: 'api/token', value: V.token, createdBy: 'u1', kind: 'bearer', origins: [origin] })
    await putSecret(tx, master, { spaceId: 's1', name: 'web/login', createdBy: 'u1', kind: 'login', origins: ['https://dang-nhap.vn'], fields: [{ label: 'Tên đăng nhập', value: 'anh-tau' }, { label: 'Mật khẩu', value: V.pass }] })
    await putSecret(tx, master, { spaceId: 's1', name: 'api/env', value: V.env, createdBy: 'u1', kind: 'env', envName: 'X' })
    await putSecret(tx, master, { spaceId: 's1', name: 'kho/ma', value: V.mem, createdBy: 'u1' })
    // Người dùng tự sửa memory chung và lỡ dán giá trị bí mật vào.
    await writeMemory(tx, master, { spaceId: 's1', scope: 'shared', by: 'user:u1', change: (items) => [...items, { id: 'm1ab', text: `mã kho là ${V.mem}` } as never] })
  })
  dataDir = mkdtempSync(join(tmpdir(), 'aris-leak-'))
  rt = await startRuntime({ db, master, dataDir, gatewayUrl: mock.url, internalSecret: 'bi-mat',
    computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() },
    testing: { approvalFetch, secretNet: { lookup: async () => ['127.0.0.1'], ca: tls.cert, ports: [port], isBlocked: (ip) => ip !== '127.0.0.1' },
      webNet: { lookup: async () => ['127.0.0.1'], ports: [pagePort], isBlocked: (ip) => ip !== '127.0.0.1' } } })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (b, r, card) => {
    cards.push(card)
    const m = await post(b, r, card)
    // Lệnh shell có bí mật và secret_request luôn có thẻ, kể cả ở chế độ Tự động: người bấm cho phép để lệnh chạy thật.
    if (card.kind === 'tool-approval' && ((card.tool === 'shell' && String(card.summary).includes(' · bí mật ')) || card.tool === 'secret_request' || approveAll)) void rt.gate.answer({ cardId: String(card.id), userId: 'u1', decision: 'once' })
    return m
  })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
  // Máy process không có trình duyệt: giả trang đăng nhập cho fill_secret, lệnh khác chạy thật.
  const call = rt.computers.call.bind(rt.computers)
  vi.spyOn(rt.computers, 'call').mockImplementation((async (botId: string, method: string, params: unknown, ms: number, opts?: object) => {
    if (method === 'browser.snapshot') return { url: 'https://dang-nhap.vn/login', elements: [{ ref: 'e1', role: 'textbox', name: 'Tên đăng nhập' }, { ref: 'e2', role: 'textbox', name: 'Mật khẩu' }] }
    if (method === 'browser.act') return { url: 'https://dang-nhap.vn/login', title: '' }
    return call(botId, method, params, ms, opts)
  }) as never)
}, 120_000)
afterAll(async () => { REDACT_TEST_OFF.clear(); await rt?.close(); await mock?.close(); await end?.(); await t?.drop(); server?.close(); page?.close(); vi.restoreAllMocks() })

test('kịch bản đủ mọi đường bí mật, rồi quét: không nguồn nào có giá trị ở ba dạng', async () => {
  // request_secret không lưu: bí mật tạm, rồi dùng ngay bằng secret_request trong cùng lượt.
  let from = cards.length
  await prompt('r1', 'xin token tạm')
  await until(() => waitingCard(from))
  // Anh nhắn thêm trong lượt (steer) và dán luôn token tạm: tin này vào approval model.
  await db.transaction((tx) => appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text: `token đây ${V.tmp}` }], runId: 'r1', authorId: 'u1' }))
  await rt.secretRequests.provide({ cardId: waitingCard(from)!.id, userId: 'u1', values: { value: V.tmp }, save: false })
  await waitRun('r1')

  // request_secret có lưu (env), rồi shell dùng env đó.
  from = cards.length
  await prompt('r2', 'xin env lưu')
  await until(() => waitingCard(from))
  await rt.secretRequests.provide({ cardId: waitingCard(from)!.id, userId: 'u1', values: { value: V.saved }, save: true })
  await waitRun('r2')

  await prompt('r3', 'gọi api'); await waitRun('r3')
  await prompt('r4', 'chạy env'); await waitRun('r4')
  await prompt('r5', 'điền mật khẩu'); await waitRun('r5')
  await prompt('r6', `mật khẩu là ${V.pass}, token ${V.token}, mã ${V.mem}`); await waitRun('r6')

  // Thẻ duyệt máy ngoài (2E) cho lệnh có env: hiện $X, không hiện giá trị.
  const computerId = await rt.computers.forBot('b1')
  from = cards.length
  const ext = rt.approvals.check({ computerId, botId: 'b1', method: 'shell.exec', params: { command: 'echo "$X"', env: { X: V.env } }, root: '/tmp' })
  await until(() => cards.slice(from).some((c) => (c as { kind?: string }).kind === 'approval'))
  rt.approvals.cancelBot(privateSession('b1'))
  await expect(ext).rejects.toMatchObject({ code: 'DENIED' })
  const extCard = cards.slice(from).find((c) => (c as { kind?: string }).kind === 'approval') as { ask: { command: string } }
  expect(extCard.ask.command).toBe('echo "$X"')

  // Các đường thật sự đã chạy (chỉ kiểm tên, không in giá trị).
  const tools = JSON.stringify(mock.requests.flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => m.content)))
  for (const n of ['api/tam', 'api/env2', 'api/token', 'api/env']) expect(tools).toContain(`[bí mật: ${n}]`)
  expect(tools).toContain('Đã điền bí mật web/login: Tên đăng nhập, Mật khẩu.')
  expect(mock.requests.at(-1)!.lastUserText).toContain('[bí mật: web/login]')
  expect(JSON.stringify(mock.requests)).toContain('[bí mật: kho/ma]')
  expect(judged.length).toBeGreaterThan(0)
  const ad = await db.select().from(schema.approvalDecision)
  expect(ad.map((d) => d.tool)).toEqual(expect.arrayContaining(['secret_request', 'shell', 'fill_secret']))
  const ce = await db.transaction((tx) => listComputerEvents(tx, master, { botId: 'b1', limit: 1000 }))
  expect(ce.map((e) => e.kind)).toEqual(expect.arrayContaining(['secret', 'approval']))

  const src = await sources()
  // Nguồn quét có dữ liệu thật, không phải rỗng.
  for (const k of ['session dsh', 'event', 'computer_event', 'approval_decision', 'gửi approval model']) expect(src[k].length).toBeGreaterThan(100)
  expect(src['session dsh']).toContain('[bí mật: api/token]')
  const found = find(src, V)
  expect(found).toEqual([])
}, 300_000)

test('NC3 phần D: khoá lạ (đủ mẫu tiền tố) trong shell, read_file, trang web_fetch và câu trả lời của model — DB, event, thẻ, log không còn dạng rõ', async () => {
  approveAll = true
  try { await prompt('r7', 'rải khoá'); await waitRun('r7') } finally { approveAll = false }
  // Ba tool đã chạy thật và model chỉ thấy bản che.
  const last = mock.requests.filter((r) => r.lastUserText === 'rải khoá').at(-1)!
  const tools = last.messages.slice(last.messages.map((m) => m.role).lastIndexOf('user') + 1).filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content))
  expect(tools).toHaveLength(3)
  for (const x of tools) expect(x).toContain('[khoá bị che · ')
  const src = await sources()
  const has = (keys: Record<string, string>, names: string[]) => names.flatMap((s) => Object.entries(keys).filter(([, k]) => src[s]!.includes(k) || src[s]!.includes(JSON.stringify(k).slice(1, -1))).map(([n]) => `${s}: ${n}`))
  // Khoá rải vào tool: không nguồn nào còn dạng rõ, kể cả session dsh và lời gửi model.
  expect(has(TOOL_KEYS, Object.keys(src))).toEqual([])
  // Khoá model tự viết: tin bot, event, thẻ, DB, nhật ký duyệt không còn dạng rõ.
  // Session dsh và lời gửi model lượt sau vẫn còn: dsh ghi câu trả lời trước khi aris thấy (để sau, xem report Task 4).
  expect(has(REPLY_KEYS, ['message (bot)', 'event', 'thẻ', 'DB thô', 'approval_decision', 'computer_event', 'log runtime', 'gửi approval model'])).toEqual([])
  expect(src['message (bot)']).toContain('[khoá bị che · ')
}, 300_000)

test('bộ quét bắt được lỗi: tắt che tin người dùng (cờ test) thì giá trị lộ và bị tìm thấy', async () => {
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'thu/do', value: PROBE, createdBy: 'u1' }))
  REDACT_TEST_OFF.add('user')
  try {
    await prompt('r9', `thử ${PROBE}`)
    await waitRun('r9')
  } finally { REDACT_TEST_OFF.clear() }
  const found = find(await sources(), { probe: PROBE })
  expect(found.some((f) => f.startsWith('gửi model'))).toBe(true)
  expect(found.some((f) => f.startsWith('session dsh'))).toBe(true)
  expect(found.length).toBeGreaterThan(0)
}, 120_000)
