// THROWAWAY: Spike A, quan sát phụ. Gửi B tin followup cùng lúc vào MỘT session chưa ensure (runner đã chạy vì bot khác), xem lượt nào hỏng.
// Dùng: tsx scripts/spike-a/burst.ts [B=3] [--person]
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inArray } from '../../apps/runtime/node_modules/drizzle-orm/index.js'
import { schema } from '../../packages/db/src/index.ts'
import { startRuntime } from '../../apps/runtime/src/index.ts'
import { personSession, privateSession } from '../../apps/runtime/src/session-key.ts'
import { seed, setupEnv, sleep } from './env.ts'

const B = Number(process.argv[2] ?? 3)
const PERSON = process.argv.includes('--person')
const WARM_TARGET = process.argv.includes('--warm-target')
const e = await setupEnv()
let rt: Awaited<ReturnType<typeof startRuntime>> | undefined
try {
  await seed(e, 2)
  const { db, mock, master } = e
  await db.insert(schema.thread).values({ id: 'thw', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'api' })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'spike-a-burst-')), gatewayUrl: mock.url, internalSecret: 'spike-a' })
  // Làm nóng runner bằng bot b2 để chỉ còn session đích là lạnh.
  await db.insert(schema.run).values({ id: 'warm', orgId: 'o1', spaceId: 's1', threadId: 'th2', botId: 'b2' })
  await rt.supervisor.prompt({ botId: privateSession('b2'), runId: 'warm', text: 'chào', mode: 'followup' })
  for (let i = 0; i < 100; i++) { const [r] = await db.select().from(schema.run).where(inArray(schema.run.id, ['warm'])); if (r?.status === 'completed') break; await sleep(200) }
  const key = PERSON ? personSession('b1', 'thw') : privateSession('b1'), thread = PERSON ? 'thw' : 'th1'
  if (WARM_TARGET) {
    await db.insert(schema.run).values({ id: 'warm2', orgId: 'o1', spaceId: 's1', threadId: thread, botId: 'b1' })
    await rt.supervisor.prompt({ botId: key, runId: 'warm2', text: 'chào', mode: 'followup' })
    for (let i = 0; i < 100; i++) { const [r] = await db.select().from(schema.run).where(inArray(schema.run.id, ['warm2'])); if (r?.status === 'completed') break; await sleep(200) }
  }
  const ids = Array.from({ length: B }, (_, i) => `x${i}`)
  await Promise.all(ids.map(async (id, i) => {
    await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: thread, botId: 'b1' })
    await rt!.supervisor.prompt({ botId: key, runId: id, text: `tin ${i}`, mode: 'followup' })
  }))
  await sleep(20_000)
  const rows = await db.select().from(schema.run).where(inArray(schema.run.id, ids))
  console.log(JSON.stringify({ session: key, B, warmTarget: WARM_TARGET, result: rows.map((r) => `${r.id}:${r.status}${r.error ? `:${JSON.stringify(r.error).slice(0, 80)}` : ''}`) }))
} finally {
  await rt?.close().catch(() => {}); await e.mock.close(); await e.end(); await e.t.drop()
  console.log(`# đã dọn DB ${e.t.name}`)
}
