import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { eq } from 'drizzle-orm'
import type { FakeSlack } from '@aris/testkit'
import { ingest } from '../src/ingest.ts'
import type { MemberSendP } from '../src/member/api.ts'
import { sessionCommand } from '../src/member/session-commands.ts'
import { seedRun, startMemberHarness } from './member-setup.ts'
import type { Harness } from './harness.ts'

test('lệnh phiên khớp nguyên tin', () => {
  for (const t of ['/moi', ' /MOI ', '/mới', '/new']) expect(sessionCommand(t)).toBe('new')
  for (const t of ['/phien', '/Phiên', '/context']) expect(sessionCommand(t)).toBe('status')
  for (const t of ['/moi đi', 'moi', '/phienx', '']) expect(sessionCommand(t)).toBeNull()
})

let h: Harness, sl: FakeSlack
const sent: MemberSendP[] = []
const sessions: Array<{ op: string; userId: string; externalUserId: string }> = []
const outTexts = async () => {
  const rows = await h.db.select({ id: schema.channelMessage.id, d: schema.channelMessage.direction, s: schema.channelMessage.sender }).from(schema.channelMessage)
  return rows.filter((r) => r.d === 'out' && r.s === 'bot').length
}

beforeAll(async () => {
  ({ h, sl } = await startMemberHarness())
  h.d.member = {
    async send(p) { sent.push(p); await seedRun(h, { runId: `r${sent.length}`, userId: p.userId, botId: 'b1' }); return { threadId: `th-${p.userId}`, runId: `r${sent.length}`, messageId: 'm', eventSeq: 1, botId: 'b1', duplicate: false } },
    async answer() {},
    async session(p) { sessions.push(p); return { text: p.op === 'new' ? 'Đã sang phiên mới.' : 'Phiên này chưa có lượt nào.' } },
  }
})
afterAll(async () => { await h.close(); await sl.close() })

const dm = (externalId: string, text: string) => ({ thread: { kind: 'direct' as const, externalId: 'D-lenh' }, from: { externalId: 'U-minh', name: 'Minh' }, externalId, text, mentionsBot: true, at: h.now() })

test('DM /moi: gọi session op new, không gọi send, có một tin ra; trùng mã không gọi lần hai', async () => {
  const before = await outTexts()
  const msg = dm('7.1', '/moi')
  await ingest(h.d, 'slm', { type: 'message', message: msg })
  expect(sessions).toEqual([{ channelId: 'slm', externalUserId: 'U-minh', userId: 'minh', op: 'new' }])
  expect(sent).toEqual([])
  expect(await outTexts()).toBe(before + 1)
  const out = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.direction, 'out'))
  expect(out).toHaveLength(before + 1)
  expect(await ingest(h.d, 'slm', { type: 'message', message: msg })).toBe('duplicate')
  expect(sessions).toHaveLength(1)
})

test('DM /phien: op status', async () => {
  await ingest(h.d, 'slm', { type: 'message', message: dm('7.2', '/phiên') })
  expect(sessions.at(-1)).toMatchObject({ op: 'status' })
  expect(sent).toEqual([])
})

test('nhóm /moi có nhắc bot: đi send như tin thường', async () => {
  await ingest(h.d, 'slm', { type: 'message', message: { thread: { kind: 'group', externalId: 'C-lenh' }, from: { externalId: 'U-minh', name: 'Minh' }, externalId: '7.3', text: '/moi', mentionsBot: true, at: h.now() } })
  expect(sent.map((s) => s.text)).toEqual(['/moi'])
  expect(sessions).toHaveLength(2)
})
