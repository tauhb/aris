// Đo tiêu chí 10 của GĐ 1 (spec §12): mở trang chat (threads.prewarm), chờ 8 giây, gửi tin; tính từ lúc gọi threads.send tới lúc lời gọi model đầu tiên của lượt tới nơi.
// Đi qua RPC của API, runtime, runner thật và cổng model của API; model giả. Cần DB test (container aris-test-pgv). Thoát mã 1 khi p95 từ 2 giây trở lên.
import { loadavg } from 'node:os'
import { performance } from 'node:perf_hooks'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { startMockGateway } from '@aris/testkit'
import { rpcClient, seedCredential, startTestApi } from '../test/helpers.ts'

const SPACES = 6, ROUNDS = 9, WAIT_MS = 8_000, STAGGER_MS = 900, TARGET_MS = 2_000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
type Sample = { start: number; done: number }

const mock = await startMockGateway()
const arrived = new Map<string, number>()
// Chỉ lời gọi chính của lượt mới có tool; lời gọi phụ (đặt tên, tóm tắt) thì không.
mock.script({ when: (r) => { const id = /\[đo ([\w-]+)\]/.exec(r.lastUserText)?.[1]; if (id && r.toolNames.length && !arrived.has(id)) arrived.set(id, performance.now()); return false }, reply: {} })
const api = await startTestApi({ runtime: 'real' })
const sup = api.rt!.supervisor, db = api.deps.systemDb

async function waitFor<T>(what: string, f: () => Promise<T | undefined> | T | undefined, ms = 30_000): Promise<T> {
  for (const end = performance.now() + ms; performance.now() < end;) { const v = await f(); if (v !== undefined) return v; await sleep(10) }
  throw new Error(`hết giờ chờ ${what}`)
}

async function seat(i: number) {
  const rpc = rpcClient(api, await api.signUp(`do${i}@anphat.vn`, `Người ${i}`))
  const me = await rpc.me.get(), bot = (await rpc.bots.list({}))[0]!
  await seedCredential(api, { id: `do${i}`, orgId: me.org.id, ownerId: me.user.id, models: ['mock-a'] })
  await db.update(schema.modelCredential).set({ baseUrl: mock.url }).where(eq(schema.modelCredential.id, `do${i}`))
  await db.update(schema.bot).set({ modelProvider: `do${i}`, modelId: 'mock-a' }).where(eq(schema.bot.id, bot.id))
  const [b] = await db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, bot.id))
  return { i, rpc, botId: bot.id, orgId: me.org.id, spaceId: b!.spaceId }
}

let notReady = 0
async function sample(s: Awaited<ReturnType<typeof seat>>, id: string, warm: boolean): Promise<Sample> {
  await sup.restartRunners(s.orgId, s.spaceId)
  if (sup.runnerOf(s.spaceId)) throw new Error('runner chưa tắt trước mẫu đo')
  if (warm) { await s.rpc.threads.prewarm({ botId: s.botId }); await sleep(WAIT_MS); if (!sup.runnerOf(s.spaceId)) notReady++ }
  const t0 = performance.now()
  const { runId } = await s.rpc.threads.send({ botId: s.botId, text: `[đo ${id}] xin chào`, clientNonce: id })
  const start = await waitFor(`lời gọi model của ${id}`, () => arrived.get(id))
  await waitFor(`lượt ${id} xong`, async () => {
    const [r] = await db.select({ status: schema.run.status }).from(schema.run).where(eq(schema.run.id, runId!))
    if (r?.status === 'failed') throw new Error(`lượt ${id} lỗi`)
    return r?.status === 'completed' ? true : undefined
  })
  return { start: start - t0, done: performance.now() - t0 }
}

const at = (xs: number[], p: number) => Math.round([...xs].sort((a, b) => a - b)[Math.ceil(xs.length * p) - 1]!)
const row = (name: string, xs: number[]) => console.log(`| ${name} | ${xs.length} | ${at(xs, 0.5)} ms | ${at(xs, 0.95)} ms | ${at(xs, 1)} ms |`)

let code = 1
try {
  const seats = []
  for (let i = 0; i < SPACES; i++) seats.push(await seat(i))
  // Lần đầu của mỗi space, runtime còn cài bridge vào profile (đồng bộ, chặn cả tiến trình): đo riêng, lần lượt từng space.
  const first: Sample[] = []
  for (const s of seats) first.push(await sample(s, `first-${s.i}`, false))
  // Các space chạy lệch nhau: lúc một space gửi tin thì space khác đang mở runner, gần với lúc nhiều người dùng.
  const cold = (await Promise.all(seats.map(async (s) => { await sleep(s.i * STAGGER_MS); return sample(s, `cold-${s.i}`, false) })))
  const warm = (await Promise.all(seats.map(async (s) => {
    await sleep(s.i * STAGGER_MS)
    const out: Sample[] = []
    for (let r = 0; r < ROUNDS; r++) out.push(await sample(s, `warm-${s.i}-${r}`, true))
    return out
  }))).flat()
  console.log('| | Số lần | p50 | p95 | Lớn nhất |\n|---|---|---|---|---|')
  row('Có bật sẵn, tới lời gọi model đầu', warm.map((x) => x.start))
  row('Có bật sẵn, tới lúc lượt xong', warm.map((x) => x.done))
  row('Không bật sẵn, tới lời gọi model đầu', cold.map((x) => x.start))
  row('Lần đầu của space (cài bridge), tới lời gọi model đầu', first.map((x) => x.start))
  console.log(`Tải máy lúc đo xong: ${loadavg()[0]!.toFixed(1)}`)
  console.log(`Runner chưa mở sau ${WAIT_MS / 1000} giây: ${notReady}/${warm.length}`)
  const ok = at(warm.map((x) => x.start), 0.95) < TARGET_MS && notReady === 0
  console.log(ok ? 'ĐẠT' : 'KHÔNG ĐẠT')
  code = ok ? 0 : 1
} finally { await api.close(); await mock.close() }
process.exit(code)
