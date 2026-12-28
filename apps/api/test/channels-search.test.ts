import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { channelSpaceKey, schema, sealChannelText } from '@aris/db'
import { setupChannels } from './channels-setup.ts'

let s: Awaited<ReturnType<typeof setupChannels>>
let api: typeof s.api, minh: typeof s.minh, thao: typeof s.thao
let orgId = '', spaceId = '', botId = '', minhId = ''
beforeAll(async () => {
  s = await setupChannels()
  ;({ api, minh, thao, orgId, spaceId, botId, minhId } = s)
  await s.seedChannel('c1')
  await api.deps.systemDb.insert(schema.channelMember).values({ channelId: 'c1', userId: minhId, orgId, addedBy: s.lanId })
})
afterAll(async () => { await s?.api.close() })

const sys = () => api.deps.systemDb
async function seedThread(id: string, o: { name: string; kind?: 'direct' | 'group'; state?: string; contactState?: string; at?: Date; texts: Array<['contact' | 'bot', string]> }) {
  const key = await channelSpaceKey(sys(), api.deps.env.masterKey, spaceId)
  const contactId = `k-${id}`
  await sys().insert(schema.channelContact).values({ id: contactId, orgId, channelId: 'c1', externalId: id, displayName: o.name, state: o.contactState ?? 'allowed' })
  await sys().insert(schema.channelThread).values({ id, orgId, channelId: 'c1', kind: o.kind ?? 'direct', externalId: id, title: o.kind === 'group' ? o.name : null, contactId: o.kind === 'group' ? null : contactId,
    botId: o.state === 'pending_group' ? null : botId, state: o.state ?? 'bot', lastMessageAt: o.at ?? new Date() })
  for (const [sender, text] of o.texts) {
    const mid = randomUUID()
    await sys().insert(schema.channelMessage).values({ id: mid, orgId, channelId: 'c1', threadId: id, direction: sender === 'contact' ? 'in' : 'out', sender, contactId: sender === 'contact' ? contactId : null, text: sealChannelText(key, mid, text) })
  }
}

test('tìm khách không dấu theo tên khách và tên nhóm, chỉ tên + kênh, không tin', async () => {
  await seedThread('t-ha', { name: 'Nguyễn Thu Hà', texts: [['contact', 'Còn hàng không em?']] })
  await seedThread('t-dang', { name: 'Đặng Văn Bình', texts: [] })
  await seedThread('t-nhom', { name: 'Đại lý Hải Hà', kind: 'group', texts: [] })
  const r = await minh.channels.inboxSearch({ q: 'ha' })
  expect(r.items.map((t) => t.title).sort()).toEqual(['Nguyễn Thu Hà', 'Đại lý Hải Hà'])
  expect(r.items[0]).toEqual(expect.objectContaining({ channelId: 'c1', channelName: expect.any(String), spaceName: expect.any(String) }))
  expect(Object.keys(r.items[0]!).sort()).toEqual(['channelId', 'channelKind', 'channelName', 'id', 'kind', 'spaceName', 'title'])
  expect((await minh.channels.inboxSearch({ q: 'DANG' })).items.map((t) => t.id)).toEqual(['t-dang'])
})

test('đúng phạm vi hộp thư: người không trực kênh không thấy gì; ký tự đại diện LIKE không khớp bừa', async () => {
  expect((await thao.channels.inboxSearch({ q: 'ha' })).items).toEqual([])
  expect((await minh.channels.inboxSearch({ q: '%%' })).items).toEqual([])
  expect((await minh.channels.inboxSearch({ q: '__' })).items).toEqual([])
  expect((await minh.channels.inboxSearch({ q: '\\%' })).items).toEqual([])
})

test('tối đa 8, mới nhất trước', async () => {
  for (let i = 1; i <= 10; i++) await seedThread(`t-k${i}`, { name: `Khách lẻ ${i}`, at: new Date(Date.now() + i * 1000), texts: [] })
  const r = await minh.channels.inboxSearch({ q: 'khach le' })
  expect(r.items).toHaveLength(8)
  expect(r.items[0]!.title).toBe('Khách lẻ 10')
})

test('lấy lại theo id (Gần đây): bỏ id không thấy, không báo lỗi', async () => {
  const r = await minh.channels.inboxSearch({ ids: ['t-ha', 'khong-co', 't-dang'] })
  expect(r.items.map((t) => t.id).sort()).toEqual(['t-dang', 't-ha'])
  expect((await thao.channels.inboxSearch({ ids: ['t-ha'] })).items).toEqual([])
})

test('chữ quá ngắn bị từ chối ở contract', async () => {
  await expect(minh.channels.inboxSearch({ q: 'h' })).rejects.toThrow()
})
