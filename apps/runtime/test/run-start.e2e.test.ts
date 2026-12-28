// DB nghẽn đúng lúc ghi lượt sang "running" rồi runtime chết: chưa thao tác nào được chạy, mở lại thì gửi lại và chạy đúng một lần.
import { join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { expect, test, vi } from 'vitest'
import { schema } from '@aris/db'
import { startRestartHarness } from './restart-harness.ts'

test('ghi "running" còn kẹt thì thao tác phải chờ; giết runtime rồi mở lại: thao tác chạy đúng một lần', async () => {
  const h = await startRestartHarness()
  let release = () => {}
  let holder: Promise<void> | undefined
  try {
    const out = join(h.dir, 'out.txt')
    h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('ghi tệp'), reply: { toolCall: { name: 'shell', args: { command: `echo x >> ${out}` } } } })
    await h.db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
    // Chỉ chặn đúng lần ghi "running" (khoá tư vấn do test giữ), các lần ghi khác vào dòng lượt vẫn đi.
    await h.db.execute(sql`CREATE FUNCTION stall_start() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(7); RETURN NEW; END $$`)
    await h.db.execute(sql`CREATE TRIGGER stall_start BEFORE UPDATE ON run FOR EACH ROW WHEN (OLD.status = 'queued' AND NEW.status = 'running') EXECUTE FUNCTION stall_start()`)
    let held!: () => void
    const locked = new Promise<void>((r) => { held = r })
    holder = h.db.transaction(async (tx) => { await tx.execute(sql`SELECT pg_advisory_xact_lock(7)`); held(); await new Promise<void>((r) => { release = r }) })
    await locked
    const blocked = async () => Number((await h.db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)).rows[0]!.n)
    const row = async () => (await h.db.select().from(schema.run).where(eq(schema.run.id, 'r1')))[0]!

    await h.start()
    await h.send('send', { runId: 'r1', text: 'ghi tệp' })
    await vi.waitFor(async () => expect(await blocked()).toBe(1), { timeout: 40_000, interval: 50 })
    await vi.waitFor(() => expect(h.modelCalls()).toBeGreaterThan(0), { timeout: 20_000 })
    // Đủ lâu để lời gọi tool đi hết vòng nếu không bị giữ.
    await new Promise((r) => setTimeout(r, 4_000))
    expect.soft(h.lines('out.txt'), 'thao tác chạy khi lượt còn queued').toBe(0)
    await h.kill()
    release(); await holder
    await vi.waitFor(async () => expect(await blocked()).toBe(0), { timeout: 10_000 })

    await h.start()
    await vi.waitFor(async () => expect(['completed', 'failed', 'cancelled']).toContain((await row()).status), { timeout: 40_000, interval: 100 })
    expect((await row()).status).toBe('completed')
    expect(h.lines('out.txt'), 'số lần thao tác chạy').toBe(1)
  } finally { release(); await holder?.catch(() => {}); await h.close() }
}, 150_000)
