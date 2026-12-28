// Dữ liệu thử cho run.sh (chạy trong container api): hai space, hai bot, model giả.
// `node --import tsx verify/seed.ts` để tạo; `... verify/seed.ts chat <bot> <chữ>` để gửi một tin và chờ lượt xong.
import { eq } from 'drizzle-orm'
import { createDb, newWrappedSpaceKey, parseMasterKey, schema, seal } from '@aris/db'
import { privateSession } from '../../runtime/src/session-key.ts'

const { db, pool } = createDb(process.env.DATABASE_URL!)
const [cmd, bot = '', text = ''] = process.argv.slice(2)

if (cmd === 'chat') {
  const runId = `v-${Date.now().toString(36)}`
  await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: bot.replace('b-', ''), threadId: `th-${bot}`, botId: bot })
  const res = await fetch('http://runtime:3200/internal/prompt', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': process.env.ARIS_INTERNAL_SECRET! }, body: JSON.stringify({ botId: privateSession(bot), runId, text, mode: 'followup' }) })
  if (!res.ok) throw new Error(`prompt: ${res.status}`)
  let status = ''
  for (let i = 0; i < 240 && !['completed', 'failed', 'waiting'].includes(status); i++) {
    await new Promise((r) => setTimeout(r, 1000))
    status = (await db.select({ s: schema.run.status }).from(schema.run).where(eq(schema.run.id, runId)))[0]?.s ?? ''
  }
  console.log(`run ${bot}: ${status}`)
  if (status !== 'completed') process.exitCode = 1
} else {
  const url = await (await fetch('http://127.0.0.1:3999')).text()
  const master = parseMasterKey(process.env.ARIS_MASTER_KEY!)
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@verify.test' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'Verify', slug: 'verify' })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: url, apiKey: seal(master, 'k', 'model_credential:c1'), models: ['mock-a'] })
  for (const s of ['s1', 's2']) {
    await db.insert(schema.space).values({ id: s, orgId: 'o1', name: s, ownerId: 'u1' })
    await db.insert(schema.spaceKey).values({ spaceId: s, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, s) })
    await db.insert(schema.spaceMember).values({ spaceId: s, userId: 'u1', orgId: 'o1', role: 'owner' })
    await db.insert(schema.bot).values({ id: `b-${s}`, orgId: 'o1', spaceId: s, ownerId: 'u1', name: s, modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' })
    await db.insert(schema.thread).values({ id: `th-b-${s}`, orgId: 'o1', spaceId: s, botId: `b-${s}` })
  }
  console.log('đã tạo dữ liệu thử')
}
await pool.end()
