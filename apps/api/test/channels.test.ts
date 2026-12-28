import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { rpcClient } from './helpers.ts'
import { ChannelsError } from '../src/channels/client.ts'
import { setupChannels, TOKEN } from './channels-setup.ts'

let s: Awaited<ReturnType<typeof setupChannels>>
beforeAll(async () => { s = await setupChannels() })
afterAll(async () => { await s?.api.close() })

test('nối Telegram: token chỉ đi tới apps/channels, kênh thuộc space của bot; token sai báo "Token không đúng"', async () => {
  s.ch.next.connect = async () => { const id = await s.seedChannel('c1'); return { channelId: id } }
  const r = await s.lan.channels.connectTelegram({ token: TOKEN, botId: s.botId })
  expect(r).toEqual({ channelId: 'c1' })
  expect(s.ch.calls.at(-1)).toEqual(['connectTelegram', { orgId: s.orgId, spaceId: s.spaceId, ownerId: s.lanId, botId: s.botId, token: TOKEN }])
  const list = await s.lan.channels.list()
  expect(list.mine).toEqual([{ id: 'c1', kind: 'telegram', name: 'Shop An Phát', externalRef: '@shop_anphat_bot', externalLabel: null, audience: 'guest', status: 'connected', statusDetail: null, defaultBot: { id: s.botId, name: 'Tín', mascot: 'lam' }, role: 'owner', spaceId: s.spaceId }])
  expect(JSON.stringify(list) + JSON.stringify(await s.lan.channels.get({ channelId: 'c1' }))).not.toContain(TOKEN)
  s.ch.next.connect = async () => { throw new ChannelsError('BAD_TOKEN', 'Token không đúng') }
  await expect(s.lan.channels.connectTelegram({ token: '1234567890:sai-token-dai-du-hai-muoi', botId: s.botId })).rejects.toThrow('Token không đúng')
})

test('bot CLI bị từ chối khi nối và khi làm bot mặc định', async () => {
  await expect(s.lan.channels.connectTelegram({ token: TOKEN, botId: s.cliBotId })).rejects.toThrow('Bot chạy bằng CLI không trả lời khách được')
  await expect(s.lan.channels.update({ channelId: 'c1', patch: { defaultBotId: s.cliBotId } })).rejects.toThrow('Bot chạy bằng CLI không trả lời khách được')
})

test('người nối sửa cài đặt, thêm người trực; người trực xem được nhưng không sửa được', async () => {
  const d = await s.lan.channels.update({ channelId: 'c1', patch: { docsOnly: true, limitPerHour: 30, handoffPhrases: ['gặp nhân viên', 'hoàn tiền'] } })
  expect(d).toMatchObject({ docsOnly: true, limitPerHour: 30, handoffPhrases: ['gặp nhân viên', 'hoàn tiền'], canEdit: true })
  expect((await s.lan.channels.staffCandidates({ channelId: 'c1' })).map((u) => u.name).sort()).toEqual(['Minh', 'Thảo'])
  await s.lan.channels.addStaff({ channelId: 'c1', userId: s.minhId })
  expect((await s.minh.channels.list()).staffed.map((c) => c.id)).toEqual(['c1'])
  expect(await s.minh.channels.get({ channelId: 'c1' })).toMatchObject({ canEdit: false, staff: [{ id: s.minhId, name: 'Minh' }] })
  await expect(s.minh.channels.update({ channelId: 'c1', patch: { docsOnly: false } })).rejects.toThrow('Chỉ người nối kênh sửa được')
  await expect(s.minh.channels.addStaff({ channelId: 'c1', userId: s.thaoId })).rejects.toThrow('Chỉ người nối kênh sửa được')
  await expect(s.minh.channels.remove({ channelId: 'c1' })).rejects.toThrow('Chỉ người nối kênh sửa được')
})

test('thành viên space không trực: không thấy kênh trong danh sách của mình, không mở được chi tiết; quản trị công ty không có quyền vào hộp thư', async () => {
  expect(await s.thao.channels.list()).toEqual({ mine: [], staffed: [] })
  await expect(s.thao.channels.get({ channelId: 'c1' })).rejects.toThrow('Không có kênh này')
  expect((await s.quan.channels.inbox({ filter: 'all' })).items).toEqual([])
  expect((await s.quan.channels.summary()).show).toBe(false)
})

test('nối lại và xoá kênh đi qua apps/channels; chỉ người nối', async () => {
  await s.lan.channels.reconnect({ channelId: 'c1' })
  expect(s.ch.calls.at(-1)).toEqual(['reconnect', { channelId: 'c1' }])
  await s.lan.channels.remove({ channelId: 'c1' })
  expect(s.ch.calls.at(-1)).toEqual(['remove', { channelId: 'c1' }])
})

test('thêm người trực chỉ nhận thành viên của space kênh', async () => {
  const outsider = rpcClient(s.api, await s.api.signUp('ngoai@anphat.vn', 'Ngoại'))
  const outsiderId = (await outsider.me.get()).user.id
  await s.quan.members.invite({ email: 'ngoai@anphat.vn', role: 'member' }).catch(() => {})
  await expect(s.lan.channels.addStaff({ channelId: 'c1', userId: outsiderId })).rejects.toThrow('Người này chưa ở space của kênh')
  expect((await s.lan.channels.staffCandidates({ channelId: 'c1' })).map((u) => u.id)).not.toContain(outsiderId)
})

test('dịch lỗi từ apps/channels: sai khoá nội bộ là lỗi cấu hình, nối trùng, không có kênh', async () => {
  const fail = (code: string, msg = 'x') => { s.ch.next.connect = async () => { throw new ChannelsError(code, msg) } }
  const go = () => s.lan.channels.connectTelegram({ token: TOKEN, botId: s.botId })
  fail('FORBIDDEN', 'sai khoá'); await expect(go()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  fail('DUPLICATE'); await expect(go()).rejects.toThrow('Kênh này đã được nối')
  fail('NOT_FOUND', 'Không có kênh này'); await expect(go()).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Không có kênh này' })
  fail('BAD_REQUEST', 'thiếu token'); await expect(go()).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('nối Zalo Bot/Slack/Lark: dịch lỗi từ apps/channels (từ chối của nền tảng giữ nguyên câu, trùng, token của app khác); token không lọt vào lỗi', async () => {
  const fail = (code: string, msg = 'x') => { s.ch.next.connectApp = async () => { throw new ChannelsError(code, msg) } }
  const go = () => s.lan.channels.connect({ kind: 'lark', botId: s.botId, appId: 'cli_a1b2c3d4e5f6a7b8', appSecret: 'bi-mat-lark-dai-du-16', domain: 'lark' })
  fail('APP_REJECTED', 'App Lark chưa bật Bot'); await expect(go()).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'App Lark chưa bật Bot' })
  fail('DUPLICATE'); await expect(go()).rejects.toMatchObject({ message: 'Kênh này đã được nối ở aris' })
  fail('OTHER_BOT'); await expect(go()).rejects.toMatchObject({ message: 'Token này của bot hoặc app khác' })
  fail('BAD_TOKEN'); await expect(go()).rejects.toMatchObject({ message: 'Token không đúng' })
  fail('UNAVAILABLE'); await expect(go()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  const e = await go().catch((x: Error) => x)
  expect(JSON.stringify(e)).not.toContain('bi-mat-lark')
  s.ch.next.connectApp = undefined
  // Người không có quyền đặt bot (không phải chủ bot, không quản trị) không nối được.
  await expect(s.minh.channels.connect({ kind: 'zalo_bot', botId: s.botId, token: 'z'.repeat(30) })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('NC20 ratingsReady: Slack theo granted_scopes (null → null, có reactions:read → true, thiếu → false); kênh khác null', async () => {
  await s.seedChannel('sl-r', 'slack')
  await s.seedChannel('zo-r', 'zalo_oa')
  const set = (scopes: string[] | null) => s.api.deps.systemDb.update(schema.channel).set({ grantedScopes: scopes }).where(eq(schema.channel.id, 'sl-r'))
  expect((await s.lan.channels.get({ channelId: 'sl-r' })).ratingsReady).toBeNull()
  await set(['chat:write', 'reactions:read'])
  expect((await s.lan.channels.get({ channelId: 'sl-r' })).ratingsReady).toBe(true)
  await set(['chat:write'])
  expect((await s.lan.channels.get({ channelId: 'sl-r' })).ratingsReady).toBe(false)
  expect((await s.lan.channels.get({ channelId: 'zo-r' })).ratingsReady).toBeNull()
})
