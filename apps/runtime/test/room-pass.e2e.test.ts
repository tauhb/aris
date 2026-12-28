// GĐ 6E3 Task 6B (e2e qua runner thật + model giả): pass_to_bot chỉ có ở phiên thread phòng, không có ở phiên chat riêng của chủ phòng;
// lời gọi đi qua cửa duyệt (lượt 'room' nhiễm, sàn Hỏi) tới RoomPass và ghi ghi chú có đích.
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema, sealChannelCredential } from '@aris/db'
import { asSession, privateSession } from '../src/session-key.ts'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const ROOM_S = asSession('b1+th-room')
const slack = (id: string, bot: string, user: string) => ({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'slack', name: id, defaultBotId: bot, autoReplyStrangers: false, audience: 'member',
  credential: sealChannelCredential(h.master, id, { kind: 'slack', botToken: 'xoxb-1-aaaaaaaaaaaa', appToken: 'xapp-1-bbbbbbbbbbbb' }), externalRef: `T1:${user}` })

beforeAll(async () => {
  h = await startSubagentHarness()
  await h.db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Mai', instructions: 'x', modelProvider: 'c1', modelId: 'mock-a' })
  await h.db.insert(schema.channel).values([slack('sa', 'b1', 'U-tin'), slack('sb', 'b2', 'U-mai')])
  await h.db.insert(schema.channelMemberLink).values([{ channelId: 'sa', externalUserId: 'U-u1', userId: 'u1', orgId: 'o1', email: 'u1@x.vn' }, { channelId: 'sb', externalUserId: 'U-u1', userId: 'u1', orgId: 'o1', email: 'u1@x.vn' }])
  await h.db.insert(schema.channelRoom).values({ id: 'rm', orgId: 'o1', spaceId: 's1', platform: 'slack', externalId: 'T1:C-kd', audience: 'member', title: '#kinh-doanh', primaryChannelId: 'sa', ownerId: 'u1', ownerAcceptedAt: new Date() })
  await h.db.insert(schema.channelThread).values([
    { id: 'ga', orgId: 'o1', channelId: 'sa', kind: 'group', externalId: 'C-kd', title: '#kinh-doanh', botId: 'b1', state: 'bot', roomId: 'rm' },
    { id: 'gb', orgId: 'o1', channelId: 'sb', kind: 'group', externalId: 'C-kd', title: '#kinh-doanh', botId: 'b2', state: 'bot', roomId: 'rm' },
  ])
  await h.db.insert(schema.thread).values({ id: 'th-room', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'room', roomId: 'rm' })
})
afterAll(async () => { await h?.close() })

test('phiên thread phòng có pass_to_bot và gọi được tới RoomPass; phiên chat riêng của chủ phòng không có', async () => {
  h.mock.script({ when: h.said('[Tin trong nhóm #kinh-doanh] hỏi doanh số'), reply: { toolCall: { name: 'pass_to_bot', args: { bot: 'Mai', note: 'khách hỏi doanh số tháng' } } } })
  await h.db.insert(schema.run).values({ id: 'rp1', orgId: 'o1', spaceId: 's1', threadId: 'th-room', botId: 'b1', userId: 'u1', trigger: 'room', tainted: true, taintSource: 'nhóm Slack/Lark', approvalFloor: 'ask' })
  await h.rt.supervisor.prompt({ botId: ROOM_S, runId: 'rp1', text: '[Tin trong nhóm #kinh-doanh] hỏi doanh số', mode: 'followup' })
  await h.runIs('rp1', 'completed')
  const req = h.mock.requests.find(h.said('[Tin trong nhóm #kinh-doanh] hỏi doanh số'))!
  expect(req.toolNames).toContain('pass_to_bot')
  const last = h.mock.requests.at(-1)!.messages.filter((m) => m.role === 'tool').at(-1)
  expect(JSON.stringify(last?.content ?? '')).toContain('Đã chuyển cho Mai')
  const notes = await h.db.select().from(schema.channelMessage).where(and(eq(schema.channelMessage.roomId, 'rm'), eq(schema.channelMessage.sender, 'system')))
  expect(notes.map((n) => [n.targetChannelId, n.threadId, n.externalMsgId])).toEqual([['sb', 'ga', 'pass:rp1']])
  // Phiên chat riêng của chủ phòng (u1 là chủ bot: khoá `b1`): không có tool.
  await h.db.insert(schema.run).values({ id: 'rp2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1' })
  await h.rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'rp2', text: 'chat riêng', mode: 'followup' })
  await h.runIs('rp2', 'completed')
  expect(h.mock.requests.find(h.said('chat riêng'))!.toolNames).not.toContain('pass_to_bot')
}, 120_000)
