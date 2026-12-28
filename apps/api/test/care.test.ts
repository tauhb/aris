// NC4 Chăm sóc khách: công tắc tính năng cấp công ty (admin.features.*).
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { FEATURE_KEYS } from '@aris/contracts/channels'
import { channelSpaceKey, schema, sealChannelText } from '@aris/db'
import type { createNoopRuntime } from '../src/runtime-client.ts'
import { setupChannels } from './channels-setup.ts'

let s: Awaited<ReturnType<typeof setupChannels>>
beforeAll(async () => { s = await setupChannels() }, 120_000)
afterAll(async () => { await s.api.close() })

const customerCare = (v: { features: Array<{ key: string; enabled: boolean }> }) => v.features.find((f) => f.key === 'customer_care')

test('admin.features.get: chăm sóc khách bật theo mặc định, kèm nhãn và mô tả', async () => {
  const v = await s.quan.admin.features.get({})
  expect(customerCare(v)).toMatchObject({ key: 'customer_care', label: 'Chăm sóc khách', enabled: true })
})

test('admin.features.set: tắt rồi get trả tắt, nhật ký có feature.set; đặt lại cùng giá trị không ghi thêm', async () => {
  const off = await s.quan.admin.features.set({ key: 'customer_care', enabled: false })
  expect(customerCare(off)?.enabled).toBe(false)
  expect(customerCare(await s.quan.admin.features.get({}))?.enabled).toBe(false)
  await s.quan.admin.features.set({ key: 'customer_care', enabled: false })
  const rows = await s.api.deps.systemDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.action, 'feature.set'))
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ orgId: s.orgId, actorUserId: s.quanId, detail: { key: 'customer_care', before: true, after: false } })
  expect(customerCare(await s.quan.admin.features.set({ key: 'customer_care', enabled: true }))?.enabled).toBe(true)
})

test('admin.features.get: chỉ module available, có icon, offNote, requires, dependents', async () => {
  const v = await s.quan.admin.features.get({})
  expect(v.features.map((f) => f.key)).toEqual(['customer_care'])
  expect(v.features[0]).toMatchObject({ icon: 'inbox', own: true, enabled: true, requires: [], dependents: expect.any(Array) })
  expect(v.features[0]!.offNote).toContain('ngắt kết nối')
})

test('admin.features.set: khoá chưa available bị từ chối', async () => {
  await expect(s.quan.admin.features.set({ key: 'tables', enabled: false })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('admin.features.set: báo runtime modulesChanged sau khi đổi', async () => {
  const calls = (s.api.deps.runtime as ReturnType<typeof createNoopRuntime>).calls
  calls.length = 0
  await s.quan.admin.features.set({ key: 'customer_care', enabled: false })
  expect(calls).toContainEqual(['modulesChanged', s.orgId])
  await s.quan.admin.features.set({ key: 'customer_care', enabled: true })
})

test('me.get: có modules của công ty', async () => {
  const me = await s.lan.me.get()
  expect(me.modules.customer_care).toBe(true)
  expect(me.modules.tables).toBe(true)
})

test('thành viên thường gọi get/set bị FORBIDDEN', async () => {
  await expect(s.lan.admin.features.get({})).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(s.lan.admin.features.set({ key: 'customer_care', enabled: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test.each(FEATURE_KEYS)('cổng API: tắt %s thì channels.* trả FEATURE_OFF, summary trả off, bật lại thì hết', async (key) => {
  await s.quan.admin.features.set({ key, enabled: false })
  const off = { code: 'FORBIDDEN', message: 'FEATURE_OFF' }
  await expect(s.lan.channels.list({})).rejects.toMatchObject(off)
  await expect(s.lan.channels.send({ threadId: 'khong-co', text: 'chào' })).rejects.toMatchObject(off)
  await expect(s.lan.channels.typing({ threadId: 'khong-co', typing: true })).rejects.toMatchObject(off)
  await expect(s.lan.channels.thread({ threadId: 'khong-co' })).rejects.toMatchObject(off)
  expect(await s.lan.channels.summary({})).toMatchObject({ show: false, off: true })
  await s.quan.admin.features.set({ key, enabled: true })
  await expect(s.lan.channels.list({})).resolves.toBeTruthy()
  expect(await s.lan.channels.summary({})).toMatchObject({ off: false })
})

// ---- Task 12: hộp thư có thẻ chuyển người, lọc lý do, tin thoại, cài đặt chăm sóc khách
async function seedCare() {
  const sys = s.api.deps.systemDb, { orgId, spaceId, botId } = s
  await s.seedChannel('c-care')
  await sys.insert(schema.channelMember).values({ channelId: 'c-care', userId: s.minhId, orgId, addedBy: s.lanId })
  const key = await channelSpaceKey(sys, s.api.deps.env.masterKey, spaceId)
  const thread = async (id: string, name: string, state: string) => {
    await sys.insert(schema.channelContact).values({ id: `k-${id}`, orgId, channelId: 'c-care', externalId: id, displayName: name, state: 'allowed' })
    await sys.insert(schema.channelThread).values({ id, orgId, channelId: 'c-care', kind: 'direct', externalId: id, contactId: `k-${id}`, botId, state, lastMessageAt: new Date() })
  }
  const handoff = async (threadId: string, reason: string, summary: string | null, suggested: string | null, createdAt = new Date()) => {
    const id = randomUUID()
    await sys.insert(schema.channelHandoff).values({ id, orgId, channelId: 'c-care', threadId, reason, source: 'bot', briefState: summary ? 'ready' : 'none',
      summary: summary ? sealChannelText(key, id, summary) : null, suggestedReply: suggested ? sealChannelText(key, id, suggested) : null, createdAt })
  }
  await thread('t-mua', 'Chị Hạnh', 'needs_human')
  await handoff('t-mua', 'buying', 'Chị Hạnh muốn mua 3 thùng, hỏi giá sỉ.', 'Dạ chị, bên em báo giá sỉ như sau ạ.')
  await thread('t-gian', 'Anh Dũng', 'needs_human')
  await handoff('t-gian', 'angry', null, null)
  await thread('t-voice', 'Cô Mai', 'bot')
  const mid = randomUUID()
  await sys.insert(schema.channelMessage).values({ id: mid, orgId, channelId: 'c-care', threadId: 't-voice', direction: 'in', sender: 'contact', contactId: 'k-t-voice',
    voiceState: 'done', voiceSec: 7, transcript: sealChannelText(key, mid, 'Cho tôi hỏi giá chiếc áo này') })
  return { handoff, thread }
}

test('thread trả thẻ chuyển người đã giải mã, nhãn lý do; người không trực không đọc được', async () => {
  await seedCare()
  const d = await s.minh.channels.thread({ threadId: 't-mua' })
  expect(d.reason).toBe('buying')
  expect(d.reasonLabel).toBe('Muốn mua')
  expect(d.handoff).toMatchObject({ reason: 'buying', reasonLabel: 'Muốn mua', source: 'bot', briefState: 'ready', summary: 'Chị Hạnh muốn mua 3 thùng, hỏi giá sỉ.', suggestedReply: 'Dạ chị, bên em báo giá sỉ như sau ạ.', afterHours: false })
  expect(d.workHours).toBeNull()
  expect((await s.minh.channels.thread({ threadId: 't-voice' })).handoff).toBeNull()
  await expect(s.thao.channels.thread({ threadId: 't-mua' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('inbox lọc theo lý do chuyển người; mỗi dòng có reason, reasonLabel, reminded', async () => {
  const all = await s.minh.channels.inbox({ filter: 'needs' })
  expect(all.items.map((t) => [t.id, t.reason, t.reasonLabel, t.reminded]).sort()).toEqual([['t-gian', 'angry', 'Khách không vui', false], ['t-mua', 'buying', 'Muốn mua', false]].sort())
  expect((await s.minh.channels.inbox({ filter: 'needs', reason: 'buying' })).items.map((t) => t.id)).toEqual(['t-mua'])
  expect((await s.minh.channels.inbox({ filter: 'all', reason: 'sensitive' })).items).toEqual([])
  expect((await s.thao.channels.inbox({ filter: 'all', reason: 'buying' })).items).toEqual([])
})

test('tin thoại đã phiên âm trả voice.transcript giải mã', async () => {
  const d = await s.minh.channels.thread({ threadId: 't-voice' })
  expect(d.messages[0]!.voice).toEqual({ state: 'done', seconds: 7, transcript: 'Cho tôi hỏi giá chiếc áo này' })
  expect((await s.minh.channels.thread({ threadId: 't-mua' })).messages).toEqual([])
})

test('kênh có giờ làm việc: workHours và afterHours theo lúc chuyển người', async () => {
  await s.lan.channels.update({ channelId: 'c-care', patch: { hoursFrom: '08:00', hoursTo: '21:00' } })
  const d = await s.minh.channels.thread({ threadId: 't-mua' })
  expect(d.workHours).toMatchObject({ inside: expect.any(Boolean), openLabel: expect.stringMatching(/^\d\d:\d\d/) })
  // Giờ lúc chuyển người 02:00 sáng (theo giờ Hà Nội) nằm ngoài 08:00-21:00.
  await s.api.deps.systemDb.update(schema.channelHandoff).set({ createdAt: new Date('2026-11-20T19:00:00Z') }).where(eq(schema.channelHandoff.threadId, 't-mua'))
  expect((await s.minh.channels.thread({ threadId: 't-mua' })).handoff?.afterHours).toBe(true)
  await s.api.deps.systemDb.update(schema.channelHandoff).set({ createdAt: new Date('2026-11-20T05:00:00Z') }).where(eq(schema.channelHandoff.threadId, 't-mua'))
  expect((await s.minh.channels.thread({ threadId: 't-mua' })).handoff?.afterHours).toBe(false)
})

test('cập nhật cài đặt chăm sóc khách: lưu và đọc lại; giờ sai BAD_REQUEST; chỉ người nối sửa được; voiceAvailable theo ARIS_WHISPER_URL', async () => {
  const patch = { afterHours: 'rest' as const, hoursFrom: '08:00', hoursTo: '21:00', afterHoursText: 'Shop mở lại lúc HH:MM ạ.', remindMin: 15, yieldMin: 3, batchSec: 8, voiceListen: true }
  const d = await s.lan.channels.update({ channelId: 'c-care', patch })
  expect(d).toMatchObject(patch)
  expect(await s.lan.channels.get({ channelId: 'c-care' })).toMatchObject(patch)
  expect(d.voiceAvailable).toBe(Boolean(s.api.deps.env.whisperUrl))
  await expect(s.lan.channels.update({ channelId: 'c-care', patch: { hoursFrom: '25:00' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(s.lan.channels.update({ channelId: 'c-care', patch: { hoursFrom: null } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(s.minh.channels.update({ channelId: 'c-care', patch: { remindMin: 30 } })).rejects.toThrow('Chỉ người nối kênh sửa được')
})
