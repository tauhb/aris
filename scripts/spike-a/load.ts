// THROWAWAY: Spike A câu (a) và (b). Model giả, không gọi model thật.
// (a) N bot trong MỘT space (một tiến trình dsh), mỗi bot một session, gửi N lượt cùng lúc. Model giả chờ DELAY ms rồi trả lời
//     để các lượt chồng lên nhau. Đo: thời gian bắt đầu lượt (run.created_at → run.started_at, đều giờ CSDL), thời gian xong lượt,
//     tỉ lệ lỗi, RSS đỉnh của cây tiến trình dsh (lấy mẫu 250 ms) và RSS của runtime Node.
// (b) cờ --memory: bot b1 có thêm session thứ hai (`b1+thw`, thread loại api của chính chủ bot, thay cho khoá `<bot>#work-<id>`
//     chưa có). Hai session cùng gọi remember và save_shared_memory K lần song song, rồi so sổ.
// Dùng: tsx scripts/spike-a/load.ts <N> [--memory] [--rounds=3] [--delay=3000]
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inArray, eq, and } from '../../apps/runtime/node_modules/drizzle-orm/index.js'
import { schema, readMemory } from '../../packages/db/src/index.ts'
import { startRuntime } from '../../apps/runtime/src/index.ts'
import { personSession, privateSession } from '../../apps/runtime/src/session-key.ts'
import { pct, seed, setupEnv, sleep, treeRssMb } from './env.ts'

const N = Number(process.argv[2] ?? 5)
const MEMORY = process.argv.includes('--memory')
const arg = (k: string, d: number) => Number(process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d)
const ROUNDS = arg('rounds', 3), DELAY = arg('delay', 3000), K = arg('k', 10)

const e = await setupEnv()
let rt: Awaited<ReturnType<typeof startRuntime>> | undefined
try {
  await seed(e, N)
  const { db, mock, master } = e
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('tải'), delayMs: DELAY, reply: { text: 'Xong rồi.' } })
  // Luật model giả là tĩnh: mỗi câu nhớ một luật riêng, tham số cố định.
  for (const tag of ['main', 'work']) for (let i = 0; i < K; i++) {
    mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === `nhớ riêng ${tag}-${i}`, reply: { toolCall: { name: 'remember', args: { text: `Ghi chú riêng ${tag}-${i}` } } } })
    mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === `nhớ chung ${tag}-${i}`, reply: { toolCall: { name: 'save_shared_memory', args: { text: `Ghi chú chung ${tag}-${i}` } } } })
  }
  const dataDir = mkdtempSync(join(tmpdir(), 'spike-a-load-'))
  const t0 = Date.now()
  rt = await startRuntime({ db, master, dataDir, gatewayUrl: mock.url, internalSecret: 'spike-a' })
  console.log(`# N=${N} DELAY=${DELAY}ms ROUNDS=${ROUNDS} · runtime lên sau ${Date.now() - t0} ms · RSS node ${Math.round(process.memoryUsage().rss / 1048576)} MB`)

  let seq = 0
  const runRound = async (label: string) => {
    const ids: string[] = []
    let peak = { mb: 0, procs: 0 }
    let sampling = true
    const sampler = (async () => {
      while (sampling) {
        const r = rt!.supervisor.runnerOf('s1')
        if (r) { const s = treeRssMb(r.pid); if (s.mb > peak.mb) peak = s }
        await sleep(250)
      }
    })()
    const w0 = Date.now()
    await Promise.all(Array.from({ length: N }, async (_, i) => {
      const id = `r${++seq}`; ids.push(id)
      await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: `th${i + 1}`, botId: `b${i + 1}`, createdAt: new Date() })
      await rt!.supervisor.prompt({ botId: privateSession(`b${i + 1}`), runId: id, text: `tải ${label} ${i}`, mode: 'followup' })
    }))
    const deadline = Date.now() + 180_000
    let rows: Array<typeof schema.run.$inferSelect> = []
    while (Date.now() < deadline) {
      rows = await db.select().from(schema.run).where(inArray(schema.run.id, ids))
      if (rows.every((r) => r.status === 'completed' || r.status === 'failed')) break
      await sleep(200)
    }
    sampling = false; await sampler
    const start = rows.filter((r) => r.startedAt).map((r) => r.startedAt!.getTime() - r.createdAt.getTime())
    const total = rows.filter((r) => r.endedAt).map((r) => r.endedAt!.getTime() - r.createdAt.getTime())
    const bad = rows.filter((r) => r.status !== 'completed')
    console.log(JSON.stringify({ label, N, wallMs: Date.now() - w0, startP50: pct(start, 50), startP95: pct(start, 95), startMax: Math.max(...start),
      endP50: pct(total, 50), endP95: pct(total, 95), errors: bad.length, errorRate: bad.length / N, badStatus: bad.map((r) => `${r.id}:${r.status}:${JSON.stringify(r.error)?.slice(0, 120)}`),
      dshPeakMb: peak.mb, dshProcs: peak.procs, nodeRssMb: Math.round(process.memoryUsage().rss / 1048576) }))
  }
  for (let i = 1; i <= ROUNDS; i++) await runRound(i === 1 ? 'cold' : `warm${i - 1}`)
  await sleep(2000)
  const r = rt.supervisor.runnerOf('s1')
  if (r) console.log(JSON.stringify({ label: 'idle-after', dsh: treeRssMb(r.pid), nodeRssMb: Math.round(process.memoryUsage().rss / 1048576) }))

  if (MEMORY) {
    // Session thứ hai của b1: thread loại api của chính chủ bot → khoá b1+thw, cùng sổ 'bot' (người = chủ) và cùng sổ 'shared'.
    await db.insert(schema.thread).values({ id: 'thw', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'api' })
    const sessions = [{ key: privateSession('b1'), thread: 'th1', tag: 'main' }, { key: personSession('b1', 'thw'), thread: 'thw', tag: 'work' }]
    const waitDone = async (id: string) => {
      for (const end = Date.now() + 60_000; Date.now() < end; await sleep(100)) {
        const [r] = await db.select().from(schema.run).where(eq(schema.run.id, id))
        if (r && (r.status === 'completed' || r.status === 'failed')) return r
      }
      return (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
    }
    // Mỗi session một lượt một lúc (như người dùng thật); hai session chạy song song với nhau.
    const loop = async (s: (typeof sessions)[number]) => {
      const out: Array<typeof schema.run.$inferSelect> = []
      for (let i = 0; i < K; i++) for (const kind of ['private', 'shared'] as const) {
        const id = `m-${s.tag}-${kind === 'private' ? 'p' : 's'}-${i}`
        await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: s.thread, botId: 'b1', createdAt: new Date() })
        await rt!.supervisor.prompt({ botId: s.key, runId: id, text: kind === 'private' ? `nhớ riêng ${s.tag}-${i}` : `nhớ chung ${s.tag}-${i}`, mode: 'followup' })
        out.push(await waitDone(id))
      }
      return out
    }
    const rows = (await Promise.all(sessions.map(loop))).flat()
    const [botDoc, sharedDoc] = await db.transaction(async (tx) => [
      await readMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'b1', userId: 'u1' }),
      await readMemory(tx, master, { spaceId: 's1', scope: 'shared' }),
    ])
    const want = (kind: 'private' | 'shared') => sessions.flatMap((s) => Array.from({ length: K }, (_, i) => (kind === 'private' ? `Ghi chú riêng ${s.tag}-${i}` : `Ghi chú chung ${s.tag}-${i}`)))
    const has = (doc: { items: Array<{ text: string }> }, w: string) => doc.items.some((it) => it.text.includes(w))
    const missingBot = want('private').filter((w) => !has(botDoc, w))
    const missingShared = want('shared').filter((w) => !has(sharedDoc, w))
    const changes = await db.select().from(schema.memoryChange)
    const sessionDirs = readdirSync(join(dataDir, 'runners', 's1'), { recursive: true }).map(String).filter((p) => /bot-b1/.test(p) && !p.includes('/', p.indexOf('bot-b1')))
    console.log(JSON.stringify({ label: 'memory', K, runs: rows.length, failed: rows.filter((r) => r.status !== 'completed').map((r) => `${r.id}:${r.status}:${JSON.stringify(r.error)?.slice(0, 160)}`),
      botItems: botDoc.items.length, botRevision: botDoc.revision, missingBot, sharedItems: sharedDoc.items.length, sharedRevision: sharedDoc.revision, missingShared,
      memoryChangeRows: changes.length, sessionDirsOfB1: sessionDirs }))
  }
} finally {
  await rt?.close().catch((x) => console.error('close', x))
  await e.mock.close(); await e.end(); await e.t.drop()
  console.log(`# đã dọn: runtime, model giả, DB ${e.t.name}`)
}

