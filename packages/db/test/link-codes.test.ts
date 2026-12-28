import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq } from 'drizzle-orm'
import { createDb, issueLinkCode, redeemLinkCode, runMigrations, schema, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
const now = new Date('2026-11-02T10:00:00Z')
const min = (n: number) => new Date(now.getTime() + n * 60_000)
const ext = (channelId: string, text: string, at = now, externalUserId = 'ext1') => redeemLinkCode(sys, { channelId, externalUserId, text, now: at })
const issue = (channelId: string, userId = 'u1') => issueLinkCode(sys, { orgId: 'o1', channelId, userId, now })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.channel).values(['c1', 'c2'].map((id) => ({
    id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'telegram', name: id, autoReplyStrangers: false, credential: 'x',
  })))
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

describe('mã nối kênh', () => {
  it('phát mã 6 số, hạn 10 phút, phát lại làm mã cũ vô hiệu', async () => {
    const a = await issue('c1')
    expect(a.code).toMatch(/^\d{6}$/)
    expect(a.expiresAt.getTime() - now.getTime()).toBe(600_000)
    const b = await issue('c1')
    if (b.code !== a.code) expect(await ext('c1', a.code)).toEqual({ ok: false, reason: 'invalid' })
    expect(await sys.select().from(schema.channelLinkCode).where(eq(schema.channelLinkCode.userId, 'u1'))).toHaveLength(1)
    await sys.delete(schema.channelLinkFail)
  })
  it('đổi đúng ok, lần hai invalid, kênh khác invalid, hết hạn invalid', async () => {
    const a = await issue('c1')
    expect(await ext('c2', a.code)).toEqual({ ok: false, reason: 'invalid' })
    expect(await ext('c1', ` ${a.code}\n`)).toEqual({ ok: true, userId: 'u1' })
    expect(await ext('c1', a.code)).toEqual({ ok: false, reason: 'invalid' })
    const b = await issue('c1')
    expect(await ext('c1', b.code, min(11))).toEqual({ ok: false, reason: 'invalid' })
    await sys.delete(schema.channelLinkFail)
  })
  it('tin thường không tăng đếm sai', async () => {
    await ext('c1', 'xin chào'); await ext('c1', '12345'); await ext('c1', '1234567')
    expect(await sys.select().from(schema.channelLinkFail)).toHaveLength(0)
  })
  it('5 mã sai thì chặn kể cả mã đúng; sau 1 giờ đổi được', async () => {
    const a = await issue('c1', 'u2')
    const wrong = a.code === '000000' ? '111111' : '000000'
    for (let i = 0; i < 5; i++) expect(await ext('c1', wrong)).toEqual({ ok: false, reason: 'invalid' })
    expect(await ext('c1', a.code)).toEqual({ ok: false, reason: 'blocked' })
    expect(await ext('c1', a.code, min(59))).toEqual({ ok: false, reason: 'blocked' })
    // người ngoài khác không bị chặn lây
    expect(await ext('c1', a.code, now, 'ext2')).toEqual({ ok: true, userId: 'u2' })
    const b = await issueLinkCode(sys, { orgId: 'o1', channelId: 'c1', userId: 'u2', now: min(60) })
    expect(await ext('c1', b.code, min(61))).toEqual({ ok: true, userId: 'u2' })
  })
})
