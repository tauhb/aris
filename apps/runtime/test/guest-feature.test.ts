// NC4: cổng runtime của công tắc Chăm sóc khách: tắt thì /internal/guest/turn và /brief trả FEATURE_OFF, không chạy gì.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, setFeature, type Db } from '@aris/db'
import { FEATURE_KEYS } from '@aris/contracts/channels'
import { guestCareOn } from '../src/guest/feature.ts'
import { internalApp } from '../src/internal-api.ts'
import type { Supervisor } from '../src/supervisor.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Bán hàng', ownerId: 'lan' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' })
  await db.insert(schema.channel).values({ id: 'c1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Shop', defaultBotId: 'b1', autoReplyStrangers: true, credential: 'x', externalRef: '@shop' })
  await db.insert(schema.channelThread).values({ id: 'ct1', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '1', botId: 'b1' })
})
afterAll(async () => { await end(); await t?.drop() })

const setOn = (enabled: boolean) => db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'customer_care', enabled, userId: 'lan' }))

test.each(FEATURE_KEYS)('tắt %s: guest/turn và guest/brief trả FEATURE_OFF, không chạy; bật lại thì chạy', async () => {
  const guestTurn = vi.fn(async () => ({ status: 'error', code: 'RUN_FAILED' }) as const)
  const guestBrief = vi.fn(async () => ({ summary: 'a', suggestedReply: 'b' }))
  const app = internalApp({} as unknown as Supervisor, 'bi-mat', { guestTurn, guestBrief, guestOn: (p) => guestCareOn(db, p) })
  const post = async (path: string, body: unknown) => (await app.request(`/internal/guest/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 'bi-mat' }, body: JSON.stringify(body) })).json()
  const turn = { botId: 'b1', channelThreadId: 'ct1', docsOnly: false, text: 'chào' }
  await setOn(false)
  expect(await post('turn', turn)).toEqual({ status: 'error', code: 'FEATURE_OFF' })
  expect(await post('brief', { botId: 'b1', text: 'chào' })).toEqual({ status: 'error', code: 'FEATURE_OFF' })
  expect(guestTurn).not.toHaveBeenCalled()
  expect(guestBrief).not.toHaveBeenCalled()
  await setOn(true)
  expect(await post('turn', turn)).toEqual({ status: 'error', code: 'RUN_FAILED' })
  expect(await post('brief', { botId: 'b1', text: 'chào' })).toEqual({ summary: 'a', suggestedReply: 'b' })
  expect(guestTurn).toHaveBeenCalledTimes(1)
  expect(guestBrief).toHaveBeenCalledTimes(1)
})

test('guestCareOn: không tìm thấy hội thoại hay bot thì để chạy tiếp', async () => {
  expect(await guestCareOn(db, { botId: 'khong-co', channelThreadId: 'khong-co' })).toBe(true)
})
