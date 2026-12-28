// NC19 Task 24 vòng 1: workflows.channelTargets (phòng và cuộc trò chuyện của một kênh để chọn ở kích hoạt tin kênh / gửi tin vào kênh) và spaceId của kênh.
import { expect, test } from 'vitest'
import { schema, sealChannelCredential } from '@aris/db'
import { setupChannels } from './channels-setup.ts'

async function setup() {
  const s = await setupChannels()
  await s.seedChannel('c1')
  await s.seedChannel('cm', 'slack', { audience: 'member' })
  const db = s.api.deps.systemDb
  const other = (await s.lan.spaces.create({ name: 'Space khác' })).id
  const otherBot = (await s.lan.bots.create({ spaceId: other, name: 'Bot khác', mascot: 'tron' })).id
  await db.insert(schema.channel).values({ id: 'cx', orgId: s.orgId, spaceId: other, ownerId: s.lanId, kind: 'telegram', name: 'Kênh space khác', defaultBotId: otherBot, autoReplyStrangers: true,
    credential: sealChannelCredential(s.api.deps.env.masterKey, 'cx', { kind: 'telegram', token: '7000000003:AAE-bi-mat-ba', webhookSecret: 'w3' }), externalRef: '@khac_bot' })
  await db.insert(schema.channelRoom).values({ id: 'room_vip', orgId: s.orgId, spaceId: s.spaceId, platform: 'telegram', externalId: '-100', audience: 'guest', title: 'Khách VIP', primaryChannelId: 'c1' })
  const t = (id: string, channelId: string, o: Record<string, unknown>) => ({ id, orgId: s.orgId, channelId, kind: 'direct', externalId: id, state: 'bot', ...o })
  await db.insert(schema.channelThread).values([
    t('t_old', 'c1', { kind: 'group', title: 'Nhóm cũ', roomId: 'room_vip', lastMessageAt: new Date('2026-11-01T00:00:00Z') }),
    t('t_new', 'c1', { kind: 'group', title: 'Nhóm mới', roomId: 'room_vip', lastMessageAt: new Date('2026-11-05T00:00:00Z') }),
    t('t_dm', 'c1', { title: null, lastMessageAt: new Date('2026-11-03T00:00:00Z') }),
    t('t_mem', 'cm', { kind: 'group', title: 'Nhóm nội bộ', lastMessageAt: new Date('2026-11-02T00:00:00Z') }),
  ] as never)
  const { id } = await s.lan.workflows.create({ spaceId: s.spaceId, name: 'Quy trình kênh' })
  return { ...s, db, wf: id, other }
}

test('channels.list có spaceId của kênh', async () => {
  const s = await setup()
  const rows = (await s.lan.channels.list()).mine
  expect(rows.find((r) => r.id === 'c1')!.spaceId).toBe(s.spaceId)
  expect(rows.find((r) => r.id === 'cx')!.spaceId).toBe(s.other)
  await s.api.close()
})

test('channelTargets: cuộc trò chuyện mới nhất trước, phòng theo room_id của kênh, gồm tên phòng', async () => {
  const s = await setup()
  const r = await s.lan.workflows.channelTargets({ id: s.wf, channelId: 'c1' })
  expect(r.threads.map((x) => [x.id, x.kind])).toEqual([['t_new', 'group'], ['t_dm', 'direct'], ['t_old', 'group']])
  expect(r.threads[0]!.name).toBe('Nhóm mới')
  expect(r.threads[1]!.name.length).toBeGreaterThan(0)
  expect(r.rooms).toEqual([{ id: 'room_vip', name: 'Khách VIP' }])
  await s.api.close()
})

test('channelTargets: kênh Thành viên cũng đọc được; tối đa 200 cuộc trò chuyện', async () => {
  const s = await setup()
  expect((await s.lan.workflows.channelTargets({ id: s.wf, channelId: 'cm' })).threads.map((x) => x.id)).toEqual(['t_mem'])
  await s.db.insert(schema.channelThread).values(Array.from({ length: 210 }, (_, i) => ({ id: `bulk${i}`, orgId: s.orgId, channelId: 'c1', kind: 'direct', externalId: `b${i}`, state: 'bot', lastMessageAt: new Date(Date.UTC(2026, 10, 10, 0, 0, i)) })) as never)
  const r = await s.lan.workflows.channelTargets({ id: s.wf, channelId: 'c1' })
  expect(r.threads).toHaveLength(200)
  expect(r.threads[0]!.id).toBe('bulk209')
  // Phòng không phụ thuộc giới hạn 200 của danh sách cuộc trò chuyện.
  expect(r.rooms).toEqual([{ id: 'room_vip', name: 'Khách VIP' }])
  await s.api.close()
})

test('channelTargets: người không thấy kênh (thành viên space không trực), kênh space khác, người ngoài → NOT_FOUND', async () => {
  const s = await setup()
  await expect(s.thao.workflows.channelTargets({ id: s.wf, channelId: 'c1' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(s.lan.workflows.channelTargets({ id: s.wf, channelId: 'cx' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(s.lan.workflows.channelTargets({ id: s.wf, channelId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(s.quan.workflows.channelTargets({ id: s.wf, channelId: 'c1' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await s.lan.channels.addStaff({ channelId: 'c1', userId: s.thaoId })
  expect((await s.thao.workflows.channelTargets({ id: s.wf, channelId: 'c1' })).rooms).toHaveLength(1)
  await s.api.close()
})

test('channelTargets: kênh Thành viên chỉ có nhóm (bỏ chat riêng); kênh khách bỏ hội thoại nguồn Thành viên', async () => {
  const s = await setup()
  await s.db.insert(schema.channelThread).values({ id: 't_memd', orgId: s.orgId, channelId: 'cm', kind: 'direct', externalId: 'dm1', state: 'bot', lastMessageAt: new Date('2026-11-09T00:00:00Z') } as never)
  expect((await s.lan.workflows.channelTargets({ id: s.wf, channelId: 'cm' })).threads.map((x) => x.id)).toEqual(['t_mem'])
  await s.db.insert(schema.channelThread).values({ id: 't_run', orgId: s.orgId, channelId: 'c1', kind: 'direct', externalId: 'ru', botId: s.botId, state: 'bot', lastMessageAt: new Date('2026-11-09T00:00:00Z') } as never)
  const [th] = await s.db.insert(schema.thread).values({ orgId: s.orgId, spaceId: s.spaceId, botId: s.botId, userId: s.thaoId }).returning()
  const [run] = await s.db.insert(schema.run).values({ orgId: s.orgId, spaceId: s.spaceId, threadId: th!.id, botId: s.botId, userId: s.thaoId }).returning()
  await s.db.insert(schema.channelMemberRun).values({ runId: run!.id, orgId: s.orgId, channelId: 'c1', channelThreadId: 't_run', userId: s.thaoId, externalUserId: 'ru', arisThreadId: th!.id, botId: s.botId, afterSeq: 0 })
  expect((await s.lan.workflows.channelTargets({ id: s.wf, channelId: 'c1' })).threads.map((x) => x.id)).not.toContain('t_run')
  await s.api.close()
})

test('channelTargets: q tìm theo tên phía máy chủ (không phân biệt hoa thường, % và _ là chữ thường)', async () => {
  const s = await setup()
  expect((await s.lan.workflows.channelTargets({ id: s.wf, channelId: 'c1', q: 'MỚI' })).threads.map((x) => x.id)).toEqual(['t_new'])
  expect((await s.lan.workflows.channelTargets({ id: s.wf, channelId: 'c1', q: 'nhóm' })).threads.map((x) => x.id)).toEqual(['t_new', 't_old'])
  expect((await s.lan.workflows.channelTargets({ id: s.wf, channelId: 'c1', q: '%' })).threads).toEqual([])
  // Không dấu như hộp thư (aris_fold).
  expect((await s.lan.workflows.channelTargets({ id: s.wf, channelId: 'c1', q: 'moi' })).threads.map((x) => x.id)).toEqual(['t_new'])
  expect((await s.lan.workflows.channelTargets({ id: s.wf, channelId: 'c1', q: 'NHOM' })).threads.map((x) => x.id)).toEqual(['t_new', 't_old'])
  await s.api.close()
})
