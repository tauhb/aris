import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ZaloLoginT } from '@aris/contracts/channels'
import { ChannelsError } from '../src/channels/client.ts'
import { setupChannels } from './channels-setup.ts'

let s: Awaited<ReturnType<typeof setupChannels>>
beforeAll(async () => { s = await setupChannels() })
afterAll(async () => { await s?.api.close() })

test('bắt đầu quét mã kênh mới: chủ bot gọi được, API đặt ownerId/orgId/space của bot; thành viên không phải chủ bot bị từ chối; bot CLI bị từ chối', async () => {
  const r = await s.lan.channels.zaloStart({ botId: s.botId })
  expect(r).toEqual({ loginId: 'lg1', login: { state: 'qr', image: 'data:image/png;base64,AAAA' } })
  expect(s.ch.calls.at(-1)).toEqual(['zaloStart', { ownerId: s.lanId, orgId: s.orgId, spaceId: s.spaceId, botId: s.botId }])
  await expect(s.minh.channels.zaloStart({ botId: s.botId })).rejects.toThrow('Chỉ chủ bot hoặc quản trị mới đặt bot này trả lời khách')
  await expect(s.lan.channels.zaloStart({ botId: s.cliBotId })).rejects.toThrow('Bot chạy bằng CLI không trả lời khách được')
})

test('Quét lại: chỉ người nối, chỉ kênh Zalo', async () => {
  const z = await s.seedChannel('cz1', 'zalo_personal'), tg = await s.seedChannel('ct1')
  await s.lan.channels.addStaff({ channelId: z, userId: s.minhId })
  await expect(s.minh.channels.zaloStart({ channelId: z })).rejects.toThrow('Chỉ người nối kênh sửa được')
  await expect(s.lan.channels.zaloStart({ channelId: tg })).rejects.toThrow('Kênh này không phải Zalo cá nhân')
  await s.lan.channels.zaloStart({ channelId: z })
  expect(s.ch.calls.at(-1)).toEqual(['zaloStart', { ownerId: s.lanId, channelId: z }])
  await expect(s.thao.channels.zaloStart({ channelId: z })).rejects.toThrow('Không có kênh này')
})

test('hỏi trạng thái và huỷ luôn kèm id người đang đăng nhập; Nối lại kiểu Telegram bị từ chối với kênh Zalo', async () => {
  expect(await s.minh.channels.zaloStatus({ loginId: 'lg1' })).toEqual({ state: 'scanned', name: 'An Phát Shop' })
  expect(s.ch.calls.at(-1)).toEqual(['zaloStatus', { loginId: 'lg1', userId: s.minhId }])
  await s.lan.channels.zaloCancel({ loginId: 'lg1' })
  expect(s.ch.calls.at(-1)).toEqual(['zaloCancel', { loginId: 'lg1', userId: s.lanId }])
  await expect(s.lan.channels.reconnect({ channelId: 'cz1' })).rejects.toThrow('Kênh Zalo cá nhân nối lại bằng cách quét mã')
})

test('danh sách kênh có số che; dịch lỗi BUSY, NOT_FOUND (lượt hết hạn)', async () => {
  const list = await s.lan.channels.list()
  expect(list.mine.find((c) => c.id === 'cz1')).toMatchObject({ kind: 'zalo_personal', externalLabel: '0912 *** 456' })
  s.ch.next.zaloStart = async () => { throw new ChannelsError('BUSY', 'Đang có nhiều lượt quét mã, thử lại sau') }
  await expect(s.lan.channels.zaloStart({ botId: s.botId })).rejects.toThrow('Đang có nhiều lượt quét mã, thử lại sau')
  s.ch.next.zaloStatus = async () => { throw new ChannelsError('NOT_FOUND', 'Lượt quét mã đã hết hạn') }
  await expect(s.lan.channels.zaloStatus({ loginId: 'x' })).rejects.toThrow('Lượt quét mã đã hết hạn')
  delete s.ch.next.zaloStart; delete s.ch.next.zaloStatus
})

test('đầu vào: cần đúng một trong botId / channelId', async () => {
  await expect(s.lan.channels.zaloStart({})).rejects.toThrow()
  await expect(s.lan.channels.zaloStart({ botId: s.botId, channelId: 'cz1' })).rejects.toThrow()
})

test('N-5: hai người cùng công ty nối hai số khác nhau; quá 2 lượt báo tiếng Việt; DUPLICATE/OTHER_ACCOUNT đi nguyên câu; lượt người khác → NOT_FOUND', async () => {
  const minhBot = (await s.minh.bots.create({ spaceId: s.spaceId, name: 'Hợp', mascot: 'lam' })).id
  s.ch.next.zaloStart = async () => ({ loginId: 'lgA', login: { state: 'qr', image: 'data:image/png;base64,AAAA' } })
  await s.lan.channels.zaloStart({ botId: s.botId })
  const lanCall = s.ch.calls.at(-1)
  s.ch.next.zaloStart = async () => ({ loginId: 'lgB', login: { state: 'qr', image: 'data:image/png;base64,BBBB' } })
  const rb = await s.minh.channels.zaloStart({ botId: minhBot })
  expect(rb.loginId).toBe('lgB')
  expect(lanCall?.[1]).toMatchObject({ ownerId: s.lanId })
  expect(s.ch.calls.at(-1)).toEqual(['zaloStart', { ownerId: s.minhId, orgId: s.orgId, spaceId: s.spaceId, botId: minhBot }])

  s.ch.next.zaloStart = async () => { throw new ChannelsError('BAD_REQUEST', 'Đang có hai lượt quét mã mở') }
  await expect(s.lan.channels.zaloStart({ botId: s.botId })).rejects.toThrow('Đang có hai lượt quét mã mở')

  const dup: ZaloLoginT = { state: 'failed', code: 'DUPLICATE', message: 'Số Zalo này đã được nối ở aris' }
  s.ch.next.zaloStatus = async () => dup
  expect(await s.lan.channels.zaloStatus({ loginId: 'lgA' })).toEqual(dup)
  const other: ZaloLoginT = { state: 'failed', code: 'OTHER_ACCOUNT', message: 'Đây là số Zalo khác. Quét bằng số đã nối kênh này.' }
  s.ch.next.zaloStatus = async () => other
  expect(await s.lan.channels.zaloStatus({ loginId: 'lgA' })).toEqual(other)

  // apps/channels chỉ nhận lượt của đúng userId; API luôn gửi userId của người gọi nên lượt người khác → NOT_FOUND
  s.ch.next.zaloStatus = async () => { throw new ChannelsError('NOT_FOUND', 'Lượt quét mã đã hết hạn') }
  await expect(s.minh.channels.zaloStatus({ loginId: 'lgA' })).rejects.toThrow('Lượt quét mã đã hết hạn')
  expect(s.ch.calls.at(-1)).toEqual(['zaloStatus', { loginId: 'lgA', userId: s.minhId }])
  delete s.ch.next.zaloStart; delete s.ch.next.zaloStatus
})

test('review T4: bot đã lưu trữ thì "Bot không dùng được"; id quá 64 ký tự bị chặn; danh sách có statusDetail', async () => {
  const { eq } = await import('drizzle-orm')
  const { schema } = await import('@aris/db')
  const old = (await s.lan.bots.create({ spaceId: s.spaceId, name: 'Cũ', mascot: 'lam' })).id
  await s.api.deps.systemDb.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, old))
  await expect(s.lan.channels.zaloStart({ botId: old })).rejects.toThrow(/Bot không dùng được|Không tìm thấy bot/)
  await expect(s.lan.channels.zaloStart({ botId: 'x'.repeat(65) })).rejects.toThrow()
  await expect(s.lan.channels.zaloStart({ channelId: 'x'.repeat(65) })).rejects.toThrow()
  await s.api.deps.systemDb.update(schema.channel).set({ status: 'disconnected', statusDetail: 'open_failed' }).where(eq(schema.channel.id, 'cz1'))
  expect((await s.lan.channels.list()).mine.find((c) => c.id === 'cz1')).toMatchObject({ status: 'disconnected', statusDetail: 'open_failed' })
})
