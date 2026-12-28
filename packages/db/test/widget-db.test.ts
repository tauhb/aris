import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, loadWidgetChannel, newWrappedSpaceKey, openChannelCredential, runMigrations, schema, sealChannelCredential, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const KEY = 'k'.repeat(32)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

describe('kênh widget trong db', () => {
  it('tạo kênh web_widget, tra theo public_key', async () => {
    await sys.insert(schema.channel).values({ id: 'w1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'web_widget', name: 'Website', defaultBotId: 'b1', autoReplyStrangers: true, publicKey: KEY, allowedOrigins: ['https://an-phat.vn'], widget: { title: 'Lan' } as never, batchSec: 2, credential: 'x' })
    await sys.update(schema.channel).set({ credential: sealChannelCredential(master, 'w1', { kind: 'web_widget', signSecret: 's'.repeat(43) }) }).where(eq(schema.channel.id, 'w1'))
    const row = await loadWidgetChannel(sys, KEY)
    expect(row?.id).toBe('w1')
    expect(row?.allowedOrigins).toEqual(['https://an-phat.vn'])
    expect(openChannelCredential(master, row!)).toEqual({ kind: 'web_widget', signSecret: 's'.repeat(43) })
    expect(await loadWidgetChannel(sys, 'không-có')).toBeNull()
  })

  it('kênh khác kind không có public_key, web_widget bắt buộc có', async () => {
    await expect(sys.insert(schema.channel).values({ id: 'bad1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'web_widget', name: 'X', autoReplyStrangers: true, credential: 'x' })).rejects.toThrow()
    await expect(sys.insert(schema.channel).values({ id: 'bad2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'telegram', name: 'X', autoReplyStrangers: true, publicKey: 'zz', credential: 'x' })).rejects.toThrow()
  })

  it('tin mới của hội thoại widget báo aris_widget, kênh khác thì không', async () => {
    await sys.insert(schema.channel).values({ id: 'tg1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'telegram', name: 'Tg', defaultBotId: 'b1', autoReplyStrangers: true, credential: 'x', externalRef: '@tg' })
    for (const [ch, c, th] of [['w1', 'kw', 'th-w'], ['tg1', 'kt', 'th-t']] as const) {
      await sys.insert(schema.channelContact).values({ id: c, orgId: 'o1', channelId: ch, externalId: c, displayName: 'Khách' })
      await sys.insert(schema.channelThread).values({ id: th, orgId: 'o1', channelId: ch, kind: 'direct', externalId: c, contactId: c })
    }
    const c = new pg.Client({ connectionString: t.ownerUrl }); await c.connect(); await c.query('LISTEN aris_widget')
    const got: string[] = []; c.on('notification', (n) => got.push(n.payload!))
    await sys.insert(schema.channelMessage).values({ id: 'm-w', orgId: 'o1', channelId: 'w1', threadId: 'th-w', direction: 'in', sender: 'contact', contactId: 'kw', text: 'xin chào', externalId: 'e1' })
    await sys.insert(schema.channelMessage).values({ id: 'm-t', orgId: 'o1', channelId: 'tg1', threadId: 'th-t', direction: 'in', sender: 'contact', contactId: 'kt', text: 'hi', externalId: 'e2' })
    await new Promise((r) => setTimeout(r, 300))
    expect(got.filter((x) => x === 'th-w').length).toBeGreaterThan(0)
    expect(got.every((x) => x === 'th-w')).toBe(true)

    got.length = 0
    await sys.insert(schema.channelMessage).values({ id: 'm-w2', orgId: 'o1', channelId: 'w1', threadId: 'th-w', direction: 'out', sender: 'bot', text: 'dạ' })
    await sys.insert(schema.channelOutbox).values({ id: 'ob1', orgId: 'o1', channelId: 'w1', messageId: 'm-w2' })
    await sys.update(schema.channelOutbox).set({ state: 'sent' }).where(eq(schema.channelOutbox.id, 'ob1'))
    await new Promise((r) => setTimeout(r, 300))
    expect(got.length).toBeGreaterThanOrEqual(2)
    expect(got.every((x) => x === 'th-w')).toBe(true)

    got.length = 0
    await sys.update(schema.channelThread).set({ staffTypingUntil: new Date() }).where(eq(schema.channelThread.id, 'th-w'))
    await sys.update(schema.channelThread).set({ staffTypingUntil: new Date() }).where(eq(schema.channelThread.id, 'th-t'))
    await new Promise((r) => setTimeout(r, 300))
    expect(got).toEqual(['th-w'])
    await c.end()
  })

  it('aris_app đọc được cột mới theo grant', async () => {
    const r = await withTenant(app, { userId: 'u1', orgId: 'o1' }, async (tx) => ({
      ch: await tx.select({ k: schema.channel.publicKey, o: schema.channel.allowedOrigins, w: schema.channel.widget }).from(schema.channel).where(eq(schema.channel.id, 'w1')),
      ct: await tx.select({ i: schema.channelContact.contactInfo, p: schema.channelContact.lastPage }).from(schema.channelContact).where(eq(schema.channelContact.id, 'kw')),
    }))
    expect(r.ch[0]?.k).toBe(KEY)
    expect(r.ct).toHaveLength(1)
  })

  it('aris_app không sửa được allowed_origins, widget (chỉ dịch vụ kênh ghi bằng DB hệ thống); hàm trigger đặt search_path có pg_temp', async () => {
    await expect(withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => tx.update(schema.channel).set({ allowedOrigins: ['https://x.vn'] }).where(eq(schema.channel.id, 'w1')))).rejects.toThrow()
    await expect(withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => tx.update(schema.channel).set({ widget: null }).where(eq(schema.channel.id, 'w1')))).rejects.toThrow()
    const c = new pg.Client({ connectionString: t.ownerUrl }); await c.connect()
    const { rows } = await c.query<{ proname: string; proconfig: string[] }>(`select proname, proconfig from pg_proc where proname like 'aris_widget_notify_%' order by proname`)
    await c.end()
    expect(rows.map((r) => r.proname)).toEqual(['aris_widget_notify_msg', 'aris_widget_notify_outbox', 'aris_widget_notify_thread'])
    for (const r of rows) expect(r.proconfig).toEqual(['search_path=public, pg_temp'])
  })
})
