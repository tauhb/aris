import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema, sealChannelCredential } from '@aris/db'
import { startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
const isGuest = (r: { lastUserText: string }) => r.lastUserText.includes('<guest_message')
beforeAll(async () => {
  h = await startGroupHarness()
  await h.db.insert(schema.channel).values({ id: 'c1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'telegram', name: 'Shop An Phát', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, 'c1', { kind: 'telegram', token: 't', webhookSecret: 's' }) })
  await h.db.insert(schema.channelContact).values({ id: 'k1', orgId: 'o1', channelId: 'c1', externalId: '501', displayName: 'Chị Hạnh', state: 'allowed' })
  await h.db.insert(schema.channelThread).values([
    { id: 'ct1', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '501', contactId: 'k1', botId: 'b1' },
    { id: 'ct2', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '502', botId: 'b1' },
    { id: 'ct3', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '503', botId: 'b1' },
  ])
})
afterAll(async () => { await h?.close() })
const turn = (channelThreadId: string, text: string) => h.rt.guest.run({ botId: 'b1', channelThreadId, docsOnly: false, text: `[Tin mới từ khách trên kênh Shop An Phát.]\n\n<guest_message from="Chị Hạnh">\n${text}\n</guest_message>` })
const script = (marker: string, args: Record<string, unknown>) => {
  h.mock.script({ when: (r) => r.lastRole === 'user' && isGuest(r) && r.lastUserText.includes(marker), reply: { toolCall: { name: 'handoff', args } } })
  h.mock.script({ when: (r) => r.lastRole === 'tool' && isGuest(r) && r.lastUserText.includes(marker), reply: { text: 'Dạ em chuyển nhân viên nhé.' } })
}

test('handoff có lý do chuẩn, tóm tắt và câu gợi ý trả về dạng đối tượng', async () => {
  script('mua sỉ', { reason: 'buying', summary: 'Hỏi mua sỉ', suggested_reply: 'Dạ em báo giá ạ' })
  const r = await turn('ct1', 'chị muốn mua sỉ')
  expect(r).toMatchObject({ status: 'ok', runId: expect.any(String), handoff: { reason: 'buying', summary: 'Hỏi mua sỉ', suggestedReply: 'Dạ em báo giá ạ' } })
})

test('mã hệ thống hoặc thiếu lý do thì thành unknown', async () => {
  script('mã lạ', { reason: 'error' })
  expect(await turn('ct2', 'mã lạ')).toMatchObject({ status: 'ok', handoff: { reason: 'unknown', summary: null, suggestedReply: null } })
  script('thiếu mã', {})
  expect(await turn('ct3', 'thiếu mã')).toMatchObject({ status: 'ok', handoff: { reason: 'unknown' } })
})

test('tóm tắt và câu gợi ý có khoá API dạng sk- bị che', async () => {
  const key = 'sk-abcdefghijklmnopqrstuvwxyz0123456789'
  script('có khoá', { reason: 'cant_do', summary: `Khách gửi ${key}`, suggested_reply: `Dùng ${key} nhé` })
  const r = await turn('ct1', 'có khoá')
  expect(r.status).toBe('ok')
  if (r.status === 'ok' && r.handoff && typeof r.handoff === 'object') {
    expect(r.handoff.reason).toBe('cant_do')
    expect(r.handoff.summary).not.toContain(key)
    expect(r.handoff.suggestedReply).not.toContain(key)
  } else throw new Error('handoff phải là đối tượng')
})
