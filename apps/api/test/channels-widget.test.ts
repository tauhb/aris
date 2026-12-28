import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema, sealChannelCredential } from '@aris/db'
import { defaultWidgetConfig } from '@aris/contracts/widget'
import { ChannelsError } from '../src/channels/client.ts'
import { setupChannels } from './channels-setup.ts'

let s: Awaited<ReturnType<typeof setupChannels>>
beforeAll(async () => {
  s = await setupChannels()
  await s.api.deps.systemDb.insert(schema.channel).values({ id: 'w1', orgId: s.orgId, spaceId: s.spaceId, ownerId: s.lanId, kind: 'web_widget', name: 'Website', defaultBotId: s.botId, autoReplyStrangers: true,
    batchSec: 2, publicKey: 'p'.repeat(32), allowedOrigins: ['https://an-phat.vn'], widget: defaultWidgetConfig('Website'),
    credential: sealChannelCredential(s.api.deps.env.masterKey, 'w1', { kind: 'web_widget', signSecret: 's' }), status: 'connected' })
  await s.api.deps.systemDb.insert(schema.channelMember).values({ channelId: 'w1', userId: s.minhId, orgId: s.orgId, addedBy: s.lanId })
})
afterAll(async () => { await s?.api.close() })

test('connectWidget gọi channels nội bộ với ownerId từ phiên và space của bot; trả publicKey', async () => {
  const r = await s.lan.channels.connectWidget({ botId: s.botId, name: 'Website an-phat.vn', origins: ['https://an-phat.vn'] })
  expect(r).toEqual({ channelId: 'w-new', publicKey: 'k'.repeat(32) })
  expect(s.ch.calls.at(-1)).toEqual(['widgetConnect', { orgId: s.orgId, spaceId: s.spaceId, ownerId: s.lanId, botId: s.botId, name: 'Website an-phat.vn', origins: ['https://an-phat.vn'] }])
})

test('bot CLI bị từ chối; người không có quyền trên bot cũng vậy', async () => {
  await expect(s.lan.channels.connectWidget({ botId: s.cliBotId, name: 'x', origins: [] })).rejects.toThrow('Bot chạy bằng CLI không trả lời khách được')
  await expect(s.minh.channels.connectWidget({ botId: s.botId, name: 'x', origins: [] })).rejects.toThrow('Chỉ chủ bot hoặc quản trị')
})

test('updateWidget và rotateWidgetKey chuyển actorId của người gọi; danh sách trả khoá, origin, cấu hình', async () => {
  const widget = { ...defaultWidgetConfig('Website'), accent: '#112233' }
  expect(await s.lan.channels.updateWidget({ channelId: 'w1', widget, origins: ['https://a.vn'] })).toEqual({ ok: true })
  expect(s.ch.calls.at(-1)).toEqual(['widgetUpdate', { channelId: 'w1', actorId: s.lanId, widget, origins: ['https://a.vn'] }])
  expect(await s.lan.channels.rotateWidgetKey({ channelId: 'w1' })).toEqual({ publicKey: 'r'.repeat(32) })
  expect(s.ch.calls.at(-1)).toEqual(['widgetRotate', { channelId: 'w1', actorId: s.lanId }])
  const row = (await s.lan.channels.list()).mine.find((c) => c.id === 'w1')!
  expect(row).toMatchObject({ kind: 'web_widget', publicKey: 'p'.repeat(32), allowedOrigins: ['https://an-phat.vn'], widget: { title: 'Website' } })
})

test('người không phải chủ kênh bị chặn ở API (không gọi channels); kênh khác loại bị từ chối', async () => {
  const n = s.ch.calls.length
  await expect(s.minh.channels.updateWidget({ channelId: 'w1', origins: [] })).rejects.toThrow('Chỉ người nối kênh sửa được')
  await expect(s.minh.channels.rotateWidgetKey({ channelId: 'w1' })).rejects.toThrow('Chỉ người nối kênh sửa được')
  expect(s.ch.calls.length).toBe(n)
  await s.seedChannel('t1')
  await expect(s.lan.channels.rotateWidgetKey({ channelId: 't1' })).rejects.toThrow('không phải khung chat website')
})

test('lỗi từ channels được dịch: địa chỉ sai là BAD_REQUEST với nguyên câu; FORBIDDEN là lỗi cấu hình', async () => {
  s.ch.next.widgetFail = () => new ChannelsError('BAD_ORIGIN', 'Địa chỉ website chưa đúng: http://x')
  await expect(s.lan.channels.updateWidget({ channelId: 'w1', origins: ['http://x'] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Địa chỉ website chưa đúng: http://x' })
  s.ch.next.widgetFail = () => new ChannelsError('FORBIDDEN', 'x')
  await expect(s.lan.channels.rotateWidgetKey({ channelId: 'w1' })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  delete s.ch.next.widgetFail
})
