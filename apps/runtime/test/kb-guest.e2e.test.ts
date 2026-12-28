// NC6: kb_search ở phiên khách. restrictGuestTools chỉ che tool chung của dsh (allow/deny áp lên tool toàn cục, tool đăng ký riêng cho phiên vẫn thấy),
// nên kb_search vẫn thấy và gọi được cả khi kênh cho web (docsOnly false) lẫn khi "Chỉ theo tài liệu".
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema, sealChannelCredential } from '@aris/db'
import { startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
const isGuest = (r: { lastUserText: string }) => r.lastUserText.includes('<guest_message')
beforeAll(async () => {
  h = await startGroupHarness()
  await h.db.insert(schema.channel).values({ id: 'c1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'telegram', name: 'Shop An Phát', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, 'c1', { kind: 'telegram', token: 't', webhookSecret: 's' }) })
  await h.db.insert(schema.channelThread).values([
    { id: 'ct1', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '501', botId: 'b1' },
    { id: 'ct2', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '502', botId: 'b1' },
  ])
  await h.db.insert(schema.kbCollection).values([
    { id: 'kg', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sản phẩm', forGuests: true, createdBy: 'u1' },
    { id: 'ki', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Nội bộ', createdBy: 'u1' },
  ])
  await h.db.insert(schema.botKbCollection).values([{ botId: 'b1', collectionId: 'kg', orgId: 'o1', spaceId: 's1' }, { botId: 'b1', collectionId: 'ki', orgId: 'o1', spaceId: 's1' }])
})
afterAll(async () => { await h?.close() })

const turn = (channelThreadId: string, text: string, docsOnly: boolean) => h.rt.guest.run({ botId: 'b1', channelThreadId, docsOnly, text: `[Tin mới từ khách trên kênh Shop An Phát.]\n\n<guest_message from="Chị Hạnh">\n${text}\n</guest_message>` })

for (const docsOnly of [false, true]) {
  test(`phiên khách (docsOnly ${docsOnly}): thấy và gọi được kb_search, chỉ bộ Dành cho khách`, async () => {
    const q = `đổi trả ${docsOnly}`
    h.mock.script({ when: (r) => r.lastRole === 'user' && isGuest(r) && r.lastUserText.includes(q), reply: { toolCall: { name: 'kb_search', args: { query: 'đổi trả' } } } })
    h.mock.script({ when: (r) => r.lastRole === 'tool' && isGuest(r) && r.lastUserText.includes(q), reply: { text: 'Dạ em chưa thấy trong tài liệu ạ.' } })
    const from = h.mock.requests.length
    const r = await turn(docsOnly ? 'ct2' : 'ct1', q, docsOnly)
    expect(r).toMatchObject({ status: 'ok', text: 'Dạ em chưa thấy trong tài liệu ạ.' })
    const reqs = h.mock.requests.slice(from).filter(isGuest)
    expect(reqs[0]!.toolNames).toContain('kb_search')
    // Kênh cho web: nhánh tools.restrict({ allow }) đã chạy (web_search còn), kb_search vẫn thấy.
    if (docsOnly) expect(reqs[0]!.toolNames).not.toContain('web_search')
    else expect(reqs[0]!.toolNames).toContain('web_search')
    const all = JSON.stringify(reqs.map((x) => x.messages))
    expect(all).toContain('Kho kiến thức: Sản phẩm.')
    expect(all).not.toContain('Nội bộ')
    // Lời gọi tới được runtime (không bị chặn ở bridge, runtime hay cửa duyệt): bộ rỗng nên trả câu không tìm thấy.
    expect(all).toContain('Không có đoạn nào liên quan trong Sản phẩm.')
  })
}
