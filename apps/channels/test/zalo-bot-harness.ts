import { serve } from '@hono/node-server'
import type { AddressInfo } from 'node:net'
import { and, eq } from 'drizzle-orm'
import { newWrappedSpaceKey, putFile, schema } from '@aris/db'
import { startFakeZaloBot, type FakeZaloBot } from '@aris/testkit'
import { makeAdapters } from '../src/adapters/index.ts'
import { createFileLink } from '../src/files.ts'
import { connectApp } from '../src/internal.ts'
import { publicApp } from '../src/server.ts'
import { insertMessage, loadChannel } from '../src/store.ts'
import { startHarness, type Harness } from './harness.ts'

/** Harness chung + Zalo Bot giả + listener công khai thật (webhook, `/f/:token`) + space s2 (bot b2) + kênh Zalo Bot đã nối. */
export async function startZaloBotHarness() {
  const h = await startHarness()
  const zb = await startFakeZaloBot()
  const s = serve({ fetch: publicApp(h.d).fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise<void>((r) => s.once('listening', () => r()))
  const pub = `http://127.0.0.1:${(s.address() as AddressInfo).port}`
  h.d.env.publicUrl = pub
  h.d.adapters = makeAdapters({ master: h.master, telegramApiUrl: h.tg.url, publicUrl: pub, zaloBotApiUrl: zb.url, linkFor: (p) => createFileLink(h.d, p), zalo: () => null })
  await h.db.insert(schema.space).values({ id: 's2', orgId: 'o1', name: 'Kho', ownerId: 'lan' })
  await h.db.insert(schema.spaceKey).values({ spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(h.master, 's2') })
  await h.db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's2', ownerId: 'lan', name: 'Kho' })
  const { channelId: zbChannel } = await connectApp(h.d, { kind: 'zalo_bot', orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', cred: { token: zb.token } })
  return {
    h, zb, pub, zbChannel,
    async close() { s.close(); await zb.close(); await h.close() },
  }
}

/**
 * Tệp của bot (`b1` ở s1, `b2` ở s2). `out`: ghi thêm một tin gửi ra có tệp trong hội thoại `u-file` của kênh (mô phỏng outbox).
 * Mặc định ghi tin khi tệp ở s1. `createdBy` null = tệp bot tạo trong lượt (attach_file).
 */
export async function seedFile(h: Harness, channelId: string, o: { name: string; mime: string; folder?: 'guest-docs'; spaceId?: 's1' | 's2'; data?: Buffer; createdBy?: string | null; sender?: 'bot' | 'staff'; out?: boolean }): Promise<string> {
  const botId = o.spaceId === 's2' ? 'b2' : 'b1'
  const f = await h.db.transaction((tx) => putFile(tx, h.master, { botId, name: o.name, mime: o.mime, data: o.data ?? Buffer.from('x'), createdBy: o.createdBy === undefined ? 'lan' : o.createdBy, ...(o.folder ? { folder: o.folder } : {}) }))
  if (o.out ?? o.spaceId !== 's2') {
    const ch = (await loadChannel(h.db, channelId))!
    await h.db.insert(schema.channelThread).values({ orgId: 'o1', channelId, kind: 'direct', externalId: 'u-file', botId: 'b1' }).onConflictDoNothing()
    const [th] = await h.db.select().from(schema.channelThread).where(and(eq(schema.channelThread.channelId, channelId), eq(schema.channelThread.externalId, 'u-file')))
    await h.db.transaction((tx) => insertMessage(tx, h.master, { ch, threadId: th!.id, direction: 'out', sender: o.sender ?? 'staff', fileId: f.id, ...(o.sender === 'staff' || !o.sender ? { staffId: 'lan' } : {}) }))
  }
  return f.id
}

export type ZaloBotHarness = Awaited<ReturnType<typeof startZaloBotHarness>>
export type { FakeZaloBot }
