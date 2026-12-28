// Dựng runtime trong tiến trình con cùng DB tạm, model giả và máy thật (aris-hand), để giết và mở lại như lúc sập máy.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { zstdDecompressSync } from 'node:zlib'
import { eq } from 'drizzle-orm'
import { createTestDatabase, startMockGateway, type MockGateway } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, readMessage, runMigrations, schema, seal, type Db } from '@aris/db'
import { handBin } from './hand-bin.ts'

type Ev = Record<string, any>

const FRAME = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
/** dsh ghi nối nhiều khung zstd vào một tệp, còn zstdDecompressSync chỉ giải khung đầu: tách rồi giải từng khung. */
function unzstd(raw: Buffer): string {
  let out = ''
  for (let at = raw.indexOf(FRAME); at >= 0;) {
    const next = raw.indexOf(FRAME, at + 4)
    out += zstdDecompressSync(raw.subarray(at, next < 0 ? undefined : next)).toString('utf8')
    at = next
  }
  return out
}

export interface RestartHarness {
  db: Db; mock: MockGateway; dir: string; master: Buffer
  start(): Promise<void>
  /** SIGKILL runtime, không báo trước. */
  kill(): Promise<void>
  /** SIGTERM như lúc triển khai bản mới: runtime tắt êm rồi thoát. */
  terminate(): Promise<void>
  /** Lượt mà runtime con đã báo kết thúc cho nơi nghe `onFinish`, kể từ lần start gần nhất. */
  finished(): Array<{ runId: string; status: string }>
  /** Số lời gọi model đã tới model giả. */
  modelCalls(): number
  /** Thẻ (đã giải mã) nằm ở một tin. */
  cardAt(messageId: string): Promise<Record<string, unknown> | undefined>
  /** Gửi lệnh cho runtime con; ném khi runtime báo lỗi. Trả pid runner hiện tại. */
  send(cmd: 'prompt' | 'answer' | 'drop' | 'models' | 'routine' | 'send' | 'deliver' | 'sweep' | 'budget' | 'issue' | 'steer' | 'stop' | 'retry', args?: Record<string, string>): Promise<{ runner: number | null }>
  /** Thẻ duyệt đầu tiên của tool kể từ lần start gần nhất. */
  waitCard(tool: string): Promise<{ id: string; messageId: string }>
  /** Đợi đủ `n` thẻ duyệt của tool kể từ lần start gần nhất. */
  waitCards(tool: string, n: number): Promise<Array<{ id: string; messageId: string }>>
  /** Mọi thẻ duyệt đang chờ đã đăng kể từ lần start gần nhất (đăng lại thì tính một lần). */
  cards(): Array<{ id: string; messageId: string; tool: string }>
  /** Số dòng của một tệp trong thư mục thử, 0 nếu chưa có. */
  lines(file: string): number
  /** Toàn bộ log session dsh của bot trên đĩa. */
  sessionLog(): string
  close(): Promise<void>
}

export async function startRestartHarness(o: { maxRunners?: number; /** Địa chỉ thay cho model giả (eval chen proxy vào giữa). */ gatewayUrl?: string; env?: Record<string, string> } = {}): Promise<RestartHarness> {
  const hand = handBin(), master = randomBytes(32), t = await createTestDatabase()
  await runMigrations(t.ownerUrl)
  const { db, pool } = createDb(t.ownerUrl)
  const mock = await startMockGateway()
  const gatewayUrl = o.gatewayUrl ?? mock.url
  const dir = mkdtempSync(join(tmpdir(), 'aris-restart-'))
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'member' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S1', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'M', baseUrl: gatewayUrl, apiKey: seal(master, 'k', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bot', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'ask' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })

  let p: ChildProcess | undefined, events: Ev[] = [], err = '', n = 0
  const until = async (f: (e: Ev) => boolean, ms = 30_000): Promise<Ev> => {
    for (const end = Date.now() + ms; Date.now() < end;) { const e = events.find(f); if (e) return e; await new Promise((r) => setTimeout(r, 50)) }
    throw new Error(`hết giờ chờ runtime con: ${err.slice(-1500)}`)
  }
  const gone = (c: ChildProcess) => c.exitCode !== null || c.signalCode !== null ? Promise.resolve() : new Promise<void>((r) => { c.once('exit', () => r()) })
  const h: RestartHarness = {
    db, mock, dir, master,
    async start() {
      events = []; err = ''
      // Chạy node trực tiếp (không qua lệnh tsx, vốn mở thêm một tiến trình): giết đúng tiến trình runtime.
      p = spawn(process.execPath, ['--import', 'tsx', join(import.meta.dirname, 'runtime-child.ts')], {
        cwd: join(import.meta.dirname, '..'), stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, TEST_DB: t.ownerUrl, TEST_MASTER: master.toString('hex'), TEST_DATA: join(dir, 'data'), TEST_GATEWAY: gatewayUrl, TEST_HAND: hand, ...o.env, ...(o.maxRunners ? { TEST_MAX_RUNNERS: String(o.maxRunners) } : {}) },
      })
      createInterface({ input: p.stdout! }).on('line', (l) => { if (l.startsWith('@@')) events.push(JSON.parse(l.slice(2))) })
      p.stderr!.on('data', (d) => { err = (err + String(d)).slice(-4000) })
      await until((e) => e.ev === 'ready')
    },
    async kill() { p!.kill('SIGKILL'); await gone(p!) },
    async terminate() { p!.kill('SIGTERM'); await gone(p!) },
    finished: () => events.filter((x) => x.ev === 'finished').map((x) => ({ runId: x.runId as string, status: x.status as string })),
    modelCalls: () => mock.requests.length,
    async cardAt(messageId) {
      const m = await db.transaction((tx) => readMessage(tx, master, messageId))
      const b = m?.blocks.find((x) => x.type === 'card')
      return b?.type === 'card' ? b.card : undefined
    },
    async send(cmd, args = {}) {
      const id = String(++n)
      p!.stdin!.write(`${JSON.stringify({ cmd, id, ...args })}\n`)
      const e = await until((x) => x.ev === 'done' && x.id === id)
      if (e.error) throw new Error(e.error)
      return { runner: e.runner }
    },
    waitCards: async (tool, n) => { await until(() => events.filter((x) => x.ev === 'card' && x.card.kind === 'tool-approval' && x.card.tool === tool && x.card.state === 'waiting').length >= n); return events.filter((x) => x.ev === 'card' && x.card.kind === 'tool-approval' && x.card.tool === tool && x.card.state === 'waiting').map((e) => ({ ...e.card, messageId: e.messageId }) as { id: string; messageId: string }) },
    waitCard: async (tool) => { const e = await until((x) => x.ev === 'card' && x.card.kind === 'tool-approval' && x.card.tool === tool && x.card.state === 'waiting')
      // Thẻ đăng xong mới gắn vào quyết định (hai lệnh ghi): giết runtime ở giữa thì lượt chưa đỗ được, không phải điều các test này kiểm.
      for (const end = Date.now() + 5_000; Date.now() < end;) { if ((await db.select({ id: schema.approvalDecision.id }).from(schema.approvalDecision).where(eq(schema.approvalDecision.cardMessageId, e.messageId))).length) break; await new Promise((r) => setTimeout(r, 20)) }
      return { ...e.card, messageId: e.messageId } as { id: string; messageId: string }
    },
    cards() {
      const all = events.filter((x) => x.ev === 'card' && x.card.kind === 'tool-approval' && x.card.state === 'waiting')
      return [...new Map(all.map((e) => [e.card.id, { ...e.card, messageId: e.messageId } as { id: string; messageId: string; tool: string }])).values()]
    },
    lines: (file) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8').split('\n').filter(Boolean).length : 0),
    sessionLog() {
      const root = join(dir, 'data', 'runners', 's1', 'dsh-home', 'sessions')
      if (!existsSync(root)) return ''
      return readdirSync(root, { recursive: true }).map(String).filter((f) => /session\..*jsonl(\.zstd)?$/.test(f)).sort()
        .map((f) => { const raw = readFileSync(join(root, f)); return f.endsWith('.zstd') ? unzstd(raw) : raw.toString('utf8') }).join('\n')
    },
    async close() {
      if (p && p.exitCode === null && p.signalCode === null) {
        p.stdin!.write(`${JSON.stringify({ cmd: 'close' })}\n`)
        await Promise.race([gone(p), new Promise((r) => setTimeout(r, 10_000))])
        p.kill('SIGKILL')
      }
      await mock.close(); await pool.end(); await t.drop()
      rmSync(dir, { recursive: true, force: true })
    },
  }
  return h
}
