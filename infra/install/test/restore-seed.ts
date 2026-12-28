// Dữ liệu cho restore-e2e.sh, ghi thẳng bằng hàm của @aris/db (không gọi model). Chạy trong container api.
import { createHash } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { appendMessage, createDb, createRoutine, ensureBotThread, listMessages, openFile, parseMasterKey, putSecret, revealSecret, saveFile, schema, type Tx } from '@aris/db'

const [command, botId, marker] = process.argv.slice(2) as [string, string, string]
const master = parseMasterKey(process.env.ARIS_MASTER_KEY!)
const { db, pool } = createDb(process.env.DATABASE_URL!)
const [bot] = await db.select().from(schema.bot).where(eq(schema.bot.id, botId))
if (!bot) throw new Error('không thấy bot')
const reminder = `nhac-hen-${marker}`
// Tệp 2,5 MB (ba mảnh), nội dung suy được từ marker để so sha256 sau khôi phục.
const bigName = `tep-lon-${marker}.bin`, big = Buffer.alloc(2_621_440, marker)
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const run = <T>(fn: (tx: Tx) => Promise<T>) => db.transaction(fn)
if (command === 'seed') {
  await saveFile(run, master, { botId: bot.id, name: bigName, mime: 'application/octet-stream', size: big.length, createdBy: bot.ownerId, maxBytes: big.length }, (async function* () { yield big })())
}

await db.transaction(async (tx) => {
  const thread = await ensureBotThread(tx, { botId: bot.id, userId: bot.ownerId })
  if (command === 'seed') {
    await appendMessage(tx, master, { threadId: thread.id, role: 'user', authorId: bot.ownerId, blocks: [{ type: 'text', text: `tin-${marker}` }] })
    await putSecret(tx, master, { spaceId: bot.spaceId, name: 'restore-test', value: `bimat-${marker}`, createdBy: bot.ownerId })
    const [computer] = await tx.insert(schema.computer).values({ orgId: bot.orgId, spaceId: bot.spaceId }).returning()
    console.log(`computer=${computer!.id}`)
  } else if (command === 'remind') {
    await createRoutine(tx, master, {
      spaceId: bot.spaceId, botId: bot.id, name: 'Nhắc thử', instruction: reminder, createdBy: `user:${bot.ownerId}`, timezone: 'UTC',
      trigger: { kind: 'once', at: new Date(Date.now() - 1000).toISOString(), remind: true }, now: new Date(Date.now() - 60_000),
    })
  } else {
    const texts = JSON.stringify((await listMessages(tx, master, { threadId: thread.id, limit: 100 })).map((m) => m.blocks))
    console.log(`message=${texts.includes(`tin-${marker}`)}`)
    console.log(`secret=${await revealSecret(tx, master, { spaceId: bot.spaceId, name: 'restore-test' }) === `bimat-${marker}`}`)
    console.log(`reminders=${texts.split(reminder).length - 1}`)
    const [routine] = await tx.select().from(schema.routine).where(and(eq(schema.routine.botId, bot.id), eq(schema.routine.name, 'Nhắc thử')))
    console.log(`routine_enabled=${routine?.enabled ?? 'none'}`)
    const [row] = await tx.select({ id: schema.file.id }).from(schema.file).where(eq(schema.file.name, bigName))
    const parts: Buffer[] = []
    for await (const p of (row && await openFile(run, master, row.id))?.read() ?? []) parts.push(p)
    console.log(`bigfile=${sha(Buffer.concat(parts)) === sha(big)}`)
  }
})
await pool.end()
