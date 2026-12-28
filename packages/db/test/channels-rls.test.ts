import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, sealChannelCredential, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
// An Phát: Lan nối kênh, Minh trực, Thảo cùng space nhưng không trực, Quân là quản trị công ty (không ở space).
const lan = { userId: 'lan', orgId: 'o1' }, minh = { userId: 'minh', orgId: 'o1' }, thao = { userId: 'thao', orgId: 'o1' }, quan = { userId: 'quan', orgId: 'o1' }
const as = <T>(who: typeof lan, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(app, who, fn)
const failsWith = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (v: unknown) => v as { cause?: { message?: string } })
  expect(e, 'phải lỗi').not.toBeNull()
  expect(String(e?.cause?.message ?? e)).toMatch(re)
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values(['lan', 'minh', 'thao', 'quan'].map((id) => ({ id, name: id, email: `${id}@anphat.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await sys.insert(schema.member).values([
    { id: 'm1', organizationId: 'o1', userId: 'lan', role: 'member' }, { id: 'm2', organizationId: 'o1', userId: 'minh', role: 'member' },
    { id: 'm3', organizationId: 'o1', userId: 'thao', role: 'member' }, { id: 'm4', organizationId: 'o1', userId: 'quan', role: 'owner' },
  ])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Bán hàng', ownerId: 'lan' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.spaceMember).values(['lan', 'minh', 'thao'].map((u) => ({ spaceId: 's1', userId: u, orgId: 'o1', role: u === 'lan' ? 'owner' : 'member' })))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' })
  await sys.insert(schema.channel).values({ id: 'c1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Shop An Phát', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(master, 'c1', { kind: 'telegram', token: '123:BI-MAT', webhookSecret: 'sec' }), externalRef: '@shop_anphat_bot' })
  await sys.insert(schema.channelMember).values({ channelId: 'c1', userId: 'minh', orgId: 'o1', addedBy: 'lan' })
  await sys.insert(schema.channelContact).values({ id: 'k1', orgId: 'o1', channelId: 'c1', externalId: '501', displayName: 'Chị Hạnh', state: 'allowed' })
  await sys.insert(schema.channelThread).values({ id: 't1', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '501', contactId: 'k1', botId: 'b1' })
  await sys.insert(schema.channelMessage).values({ id: 'msg1', orgId: 'o1', channelId: 'c1', threadId: 't1', direction: 'in', sender: 'contact', contactId: 'k1', text: 'x', externalId: '1' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('người nối và người trực đọc hội thoại; người cùng space không trực và quản trị công ty thì không', async () => {
  const threads = (who: typeof lan) => as(who, (tx) => tx.select({ id: schema.channelThread.id }).from(schema.channelThread))
  const msgs = (who: typeof lan) => as(who, (tx) => tx.select({ id: schema.channelMessage.id }).from(schema.channelMessage))
  expect(await threads(lan)).toHaveLength(1); expect(await threads(minh)).toHaveLength(1)
  expect(await threads(thao)).toHaveLength(0); expect(await threads(quan)).toHaveLength(0)
  expect(await msgs(thao)).toHaveLength(0); expect(await msgs(quan)).toHaveLength(0)
  expect(await as(quan, (tx) => tx.select({ id: schema.channelContact.id }).from(schema.channelContact))).toHaveLength(0)
})

test('quản trị công ty thấy danh sách kênh (tên, loại, người nối, trạng thái) nhưng không đọc được credential', async () => {
  const rows = await as(quan, (tx) => tx.select({ id: schema.channel.id, name: schema.channel.name, kind: schema.channel.kind, ownerId: schema.channel.ownerId, status: schema.channel.status }).from(schema.channel))
  expect(rows).toEqual([{ id: 'c1', name: 'Shop An Phát', kind: 'telegram', ownerId: 'lan', status: 'connected' }])
  await failsWith(as(lan, (tx) => tx.select({ c: schema.channel.credential }).from(schema.channel)), /permission denied/)
})

test('người trực không sửa được cài đặt kênh, không thêm người trực; người nối thì được', async () => {
  const r = await as(minh, (tx) => tx.update(schema.channel).set({ docsOnly: true }).where(eq(schema.channel.id, 'c1')).returning({ id: schema.channel.id }))
  expect(r).toHaveLength(0)
  await failsWith(as(minh, (tx) => tx.insert(schema.channelMember).values({ channelId: 'c1', userId: 'thao', orgId: 'o1', addedBy: 'minh' })), /row-level security/)
  const ok = await as(lan, (tx) => tx.update(schema.channel).set({ docsOnly: true }).where(eq(schema.channel.id, 'c1')).returning({ id: schema.channel.id }))
  expect(ok).toHaveLength(1)
  await failsWith(as(lan, (tx) => tx.update(schema.channel).set({ status: 'disconnected' }).where(eq(schema.channel.id, 'c1'))), /permission denied/)
})

test('người trực chỉ chèn tin của chính mình gửi ra; không sửa tin khách', async () => {
  await failsWith(as(minh, (tx) => tx.insert(schema.channelMessage).values({ orgId: 'o1', channelId: 'c1', threadId: 't1', direction: 'out', sender: 'staff', staffId: 'lan', text: 'x' })), /row-level security/)
  await as(minh, (tx) => tx.insert(schema.channelMessage).values({ orgId: 'o1', channelId: 'c1', threadId: 't1', direction: 'out', sender: 'staff', staffId: 'minh', text: 'x' }))
  const r = await as(minh, (tx) => tx.update(schema.channelMessage).set({ text: 'sửa' }).where(eq(schema.channelMessage.id, 'msg1')).returning({ id: schema.channelMessage.id }))
  expect(r).toHaveLength(0)
})

test('thread khách và lượt của nó không hiện với ai qua aris_app', async () => {
  await sys.insert(schema.thread).values({ id: 'g1', orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'channel' })
  await sys.insert(schema.run).values({ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'g1', botId: 'b1', trigger: 'channel', status: 'completed' })
  for (const who of [lan, minh, quan]) {
    expect(await as(who, (tx) => tx.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.id, 'g1')))).toHaveLength(0)
    expect(await as(who, (tx) => tx.select({ id: schema.run.id }).from(schema.run).where(eq(schema.run.id, 'r1')))).toHaveLength(0)
  }
  await failsWith(as(lan, (tx) => tx.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'channel', userId: 'lan' })), /row-level security/)
  // thread_update cũ cho user_id IS NULL, nhưng thread_read đã loại kind 'channel' nên không có hàng nào để sửa.
  expect(await as(lan, (tx) => tx.update(schema.thread).set({ segment: 9 }).where(eq(schema.thread.id, 'g1')).returning({ id: schema.thread.id }))).toHaveLength(0)
})

test('rời space thì mất quyền đọc hội thoại dù vẫn còn dòng người trực', async () => {
  await sys.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'minh'))
  expect(await as(minh, (tx) => tx.select({ id: schema.channelThread.id }).from(schema.channelThread))).toHaveLength(0)
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'minh', orgId: 'o1', role: 'member' })
})

// ===== Sửa sau review bảo mật =====
const rejects = (p: Promise<unknown>) => failsWith(p, /row-level security|violates/)
const setup2 = async () => {
  if ((await sys.select().from(schema.space).where(eq(schema.space.id, 's2'))).length) return
  await sys.insert(schema.space).values({ id: 's2', orgId: 'o1', name: 'Kho', ownerId: 'lan' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') })
  await sys.insert(schema.spaceMember).values({ spaceId: 's2', userId: 'lan', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.bot).values({ id: 'bx', orgId: 'o1', spaceId: 's2', ownerId: 'lan', name: 'Kho bot' })
  await sys.insert(schema.file).values({ id: 'fx', orgId: 'o1', spaceId: 's2', botId: 'bx', name: 'x.txt', mime: 'text/plain', size: 1, data: 'x' })
  await sys.insert(schema.channel).values({ id: 'c2', orgId: 'o1', spaceId: 's2', ownerId: 'lan', kind: 'telegram', name: 'Kênh kho', autoReplyStrangers: true, credential: 'x', externalRef: '@kho_bot' })
  await sys.insert(schema.channelThread).values({ id: 't2x', orgId: 'o1', channelId: 'c2', kind: 'direct', externalId: '900' })
}
const msg = (over: Record<string, unknown>) => ({ orgId: 'o1', channelId: 'c1', threadId: 't1', direction: 'out', sender: 'staff', staffId: 'minh', text: 'x', ...over }) as typeof schema.channelMessage.$inferInsert

test('tin người trực: không chèn vào hội thoại kênh khác, không giả khách, không đính tệp space khác', async () => {
  await setup2()
  await rejects(as(lan, (tx) => tx.insert(schema.channelMessage).values(msg({ staffId: 'lan', threadId: 't2x' }))))
  await rejects(as(minh, (tx) => tx.insert(schema.channelMessage).values(msg({ contactId: 'k1' }))))
  await rejects(as(minh, (tx) => tx.insert(schema.channelMessage).values(msg({ fileId: 'fx' }))))
})

test('hàng đợi gửi: chỉ cho tin gửi ra, không nháp, cùng kênh', async () => {
  const ob = (messageId: string) => as(minh, (tx) => tx.insert(schema.channelOutbox).values({ orgId: 'o1', channelId: 'c1', messageId }))
  await sys.insert(schema.channelMessage).values([msg({ id: 'od', draft: true, sender: 'bot', staffId: null }), msg({ id: 'oo', sender: 'bot', staffId: null })])
  await rejects(ob('od')); await rejects(ob('msg1'))
  await ob('oo')
})

test('bot của kênh và của hội thoại phải cùng space với kênh', async () => {
  await setup2()
  await rejects(as(lan, (tx) => tx.update(schema.channel).set({ defaultBotId: 'bx' }).where(eq(schema.channel.id, 'c1'))))
  await rejects(as(lan, (tx) => tx.update(schema.channelThread).set({ botId: 'bx' }).where(eq(schema.channelThread.id, 't1'))))
  await as(lan, (tx) => tx.update(schema.channelThread).set({ botId: 'b1' }).where(eq(schema.channelThread.id, 't1')))
})

test('aris_app không chèn run vào thread khách; không sửa, xoá thread khách; quyết định duyệt của lượt khách bị ẩn', async () => {
  await sys.insert(schema.thread).values({ id: 'g2', orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'channel' }).onConflictDoNothing()
  await rejects(as(lan, (tx) => tx.insert(schema.run).values({ id: 'r9', orgId: 'o1', spaceId: 's1', threadId: 'g2', botId: 'b1', trigger: 'channel', status: 'completed' })))
  expect(await as(lan, (tx) => tx.delete(schema.thread).where(eq(schema.thread.id, 'g2')).returning({ id: schema.thread.id }))).toHaveLength(0)
  await sys.insert(schema.run).values({ id: 'r2', orgId: 'o1', spaceId: 's1', threadId: 'g2', botId: 'b1', trigger: 'channel', status: 'completed' })
  await sys.insert(schema.approvalDecision).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'r2', toolCallId: 'tc', tool: 'x', summary: 's', verdict: 'allow', source: 'rule' })
  expect(await as(lan, (tx) => tx.select({ id: schema.approvalDecision.id }).from(schema.approvalDecision))).toHaveLength(0)
})

test('thêm người trực: phải là thành viên space, added_by là chính người nối', async () => {
  await setup2()
  await sys.insert(schema.user).values({ id: 'ngoai', name: 'ngoai', email: 'ngoai@x.vn' }).onConflictDoNothing()
  await rejects(as(lan, (tx) => tx.insert(schema.channelMember).values({ channelId: 'c1', userId: 'quan', orgId: 'o1', addedBy: 'lan' })))
  await rejects(as(lan, (tx) => tx.insert(schema.channelMember).values({ channelId: 'c1', userId: 'thao', orgId: 'o1', addedBy: 'minh' })))
  await as(lan, (tx) => tx.insert(schema.channelMember).values({ channelId: 'c1', userId: 'thao', orgId: 'o1', addedBy: 'lan' }))
  await as(lan, (tx) => tx.delete(schema.channelMember).where(eq(schema.channelMember.userId, 'thao')))
})

test('aris_app đọc được external_label (số Zalo che giữa) nhưng không sửa được, vẫn không đọc được credential', async () => {
  await sys.update(schema.channel).set({ externalLabel: '0912 *** 456' }).where(eq(schema.channel.id, 'c1'))
  const rows = await as(lan, (tx) => tx.select({ l: schema.channel.externalLabel }).from(schema.channel).where(eq(schema.channel.id, 'c1')))
  expect(rows).toEqual([{ l: '0912 *** 456' }])
  await failsWith(as(lan, (tx) => tx.update(schema.channel).set({ externalLabel: 'x' }).where(eq(schema.channel.id, 'c1'))), /permission denied/)
  await failsWith(as(lan, (tx) => tx.select({ c: schema.channel.credential }).from(schema.channel)), /permission denied/)
})

test('một số Zalo chỉ nối được một lần: trùng (zalo_personal, external_ref) lỗi 23505; Telegram khác nhau và Zalo khác uid thì được', async () => {
  const mk = (id: string, kind: 'telegram' | 'zalo_personal', ref: string) => ({
    id, orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind, name: id, defaultBotId: 'b1', autoReplyStrangers: false, externalRef: ref,
    credential: sealChannelCredential(master, id, kind === 'telegram' ? { kind: 'telegram', token: `9:${id}`, webhookSecret: 's' } : { kind: 'zalo_personal', uid: ref, cookie: [], imei: `imei-${id}`, userAgent: 'UA' }),
  })
  await sys.insert(schema.channel).values([mk('z1', 'zalo_personal', 'uid-100'), mk('z2', 'zalo_personal', 'uid-200'), mk('tg2', 'telegram', '@bot_hai_bot'), mk('tg3', 'telegram', '@bot_ba_bot')])
  const e = await sys.insert(schema.channel).values(mk('z3', 'zalo_personal', 'uid-100')).then(() => null, (v: unknown) => v as { cause?: { code?: string } })
  expect(e?.cause?.code).toBe('23505')
  const idx = await sys.execute(sql`select indexdef from pg_indexes where indexname = 'channel_zalo_ref_uidx'`)
  expect(String((idx.rows[0] as { indexdef: string }).indexdef)).toMatch(/WHERE.*zalo_personal/)
})

test('audience: chỉ kind chat nội bộ được member; aris_app đọc và người nối sửa được cột audience', async () => {
  // NC21b: Telegram nay được member (CHECK từ chối kind khác như messenger: xem ca ms1 bên dưới và nc21b-rls.test.ts).
  await sys.insert(schema.channel).values({ id: 'sl1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'slack', name: 'An Phát Team', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(master, 'sl1', { kind: 'slack', botToken: 'xoxb-1', appToken: 'xapp-1' }), externalRef: 'T1:U1' })
  // Review Task 1: người nối không phải quản trị công ty không bật được Thành viên; là quản trị thì được.
  await failsWith(as(lan, (tx) => tx.update(schema.channel).set({ audience: 'member' }).where(eq(schema.channel.id, 'sl1'))), /Chỉ quản trị công ty/)
  await sys.update(schema.member).set({ role: 'admin' }).where(eq(schema.member.id, 'm1'))
  try { await as(lan, (tx) => tx.update(schema.channel).set({ audience: 'member' }).where(eq(schema.channel.id, 'sl1'))) }
  finally { await sys.update(schema.member).set({ role: 'member' }).where(eq(schema.member.id, 'm1')) }
  expect(await as(minh, (tx) => tx.select({ a: schema.channel.audience }).from(schema.channel).where(eq(schema.channel.id, 'sl1')))).toEqual([{ a: 'member' }])
  await failsWith(as(minh, (tx) => tx.update(schema.channel).set({ audience: 'guest' }).where(eq(schema.channel.id, 'sl1')).returning({ id: schema.channel.id }).then((r) => { if (!r.length) throw new Error('rls chặn') })), /rls chặn/)
})

test('channel_member_link: người nối đọc và gỡ; người được gắn chỉ đọc dòng của mình; aris_app không chèn/sửa', async () => {
  await sys.insert(schema.channelMemberLink).values([
    { channelId: 'sl1', externalUserId: 'U-lan', userId: 'lan', orgId: 'o1', email: 'lan@anphat.vn' },
    { channelId: 'sl1', externalUserId: 'U-minh', userId: 'minh', orgId: 'o1', email: 'minh@anphat.vn' },
  ])
  expect((await as(lan, (tx) => tx.select().from(schema.channelMemberLink))).map((r) => r.userId).sort()).toEqual(['lan', 'minh'])
  expect((await as(minh, (tx) => tx.select().from(schema.channelMemberLink))).map((r) => r.userId)).toEqual(['minh'])
  await failsWith(as(minh, (tx) => tx.insert(schema.channelMemberLink).values({ channelId: 'sl1', externalUserId: 'U-x', userId: 'minh', orgId: 'o1', email: 'x@y' })), /permission denied/)
  await failsWith(as(lan, (tx) => tx.update(schema.channelMemberLink).set({ userId: 'lan' })), /permission denied/)
  // Người được gắn (không phải người nối) không gỡ được dòng của mình hay của người khác.
  expect(await as(minh, (tx) => tx.delete(schema.channelMemberLink).returning({ u: schema.channelMemberLink.userId }))).toEqual([])
  expect(await as(lan, (tx) => tx.delete(schema.channelMemberLink).where(eq(schema.channelMemberLink.externalUserId, 'U-minh')).returning({ u: schema.channelMemberLink.userId }))).toEqual([{ u: 'minh' }])
})

test('channel_file_link và channel_member_run: aris_app không đọc, không ghi', async () => {
  await failsWith(as(lan, (tx) => tx.select().from(schema.channelFileLink)), /permission denied/)
  await failsWith(as(lan, (tx) => tx.select().from(schema.channelMemberRun)), /permission denied/)
})

test('message.via: chỉ slack/lark/telegram/zalo_bot/zalo_personal hoặc null', async () => {
  await failsWith(sys.execute(sql`insert into message (id, org_id, space_id, thread_id, seq, role, blocks, via) select 'mv1', org_id, space_id, id, 999, 'user', 'x', 'zalo' from thread limit 1`), /message_via_chk/)
})

test('review Task 1: người nối không phải quản trị vẫn đưa kênh về Khách được', async () => {
  const r = await as(lan, (tx) => tx.update(schema.channel).set({ audience: 'guest' }).where(eq(schema.channel.id, 'sl1')).returning({ id: schema.channel.id }))
  expect(r).toEqual([{ id: 'sl1' }])
})

test('review Task 1: người trực chèn tin không được đặt card hay replaces_id (chỉ apps/channels ghi)', async () => {
  const base = { orgId: 'o1', channelId: 'c1', threadId: 't1', direction: 'out', sender: 'staff', staffId: 'minh', text: 'x' }
  await failsWith(as(minh, (tx) => tx.insert(schema.channelMessage).values({ ...base, card: 'the' })), /row-level security/)
  await failsWith(as(minh, (tx) => tx.insert(schema.channelMessage).values({ ...base, replacesId: 'msg1' })), /row-level security/)
  const ok = await as(minh, (tx) => tx.insert(schema.channelMessage).values(base).returning({ id: schema.channelMessage.id }))
  expect(ok).toHaveLength(1)
})

test('message.via: API ghi được qua aris_app (route nội bộ chạy bằng RLS của người nhắn)', async () => {
  await sys.execute(sql`insert into thread (id, org_id, space_id, kind) values ('th-via', 'o1', 's1', 'group')`)
  await as(lan, (tx) => tx.execute(sql`insert into message (id, org_id, space_id, thread_id, seq, role, blocks, via) values ('mv2', 'o1', 's1', 'th-via', 1, 'user', '[]', 'slack')`))
})

test('kênh đã ở chế độ Thành viên: người nối (không phải quản trị) vẫn sửa được tên kênh', async () => {
  await sys.update(schema.channel).set({ audience: 'member' }).where(eq(schema.channel.id, 'sl1'))
  const r = await as(lan, (tx) => tx.update(schema.channel).set({ name: 'An Phát Team 2' }).where(eq(schema.channel.id, 'sl1')).returning({ id: schema.channel.id }))
  expect(r).toEqual([{ id: 'sl1' }])
})

test('review Task 1: ràng buộc phụ (link tệp ≤ 3 lượt, hạn sau lúc tạo; một người một dòng gắn mỗi kênh; replaces_id SET NULL; bot_id FK)', async () => {
  const cons = await sys.execute(sql`select conname, convalidated from pg_constraint where conname in ('channel_file_link_uses_chk','channel_file_link_exp_chk','channel_member_run_bot_id_bot_id_fk','channel_message_replaces_id_channel_message_id_fk','message_via_chk') order by conname`)
  expect(cons.rows).toEqual([
    { conname: 'channel_file_link_exp_chk', convalidated: true }, { conname: 'channel_file_link_uses_chk', convalidated: true },
    { conname: 'channel_member_run_bot_id_bot_id_fk', convalidated: true }, { conname: 'channel_message_replaces_id_channel_message_id_fk', convalidated: true },
    { conname: 'message_via_chk', convalidated: true },
  ])
  await sys.insert(schema.channelMemberLink).values({ channelId: 'sl1', externalUserId: 'U-thao-1', userId: 'thao', orgId: 'o1', email: 'thao@anphat.vn' })
  await failsWith(sys.insert(schema.channelMemberLink).values({ channelId: 'sl1', externalUserId: 'U-thao-2', userId: 'thao', orgId: 'o1', email: 'thao@anphat.vn' }), /channel_member_link_user_uidx/)
  await sys.insert(schema.channelMessage).values([
    { id: 'orig', orgId: 'o1', channelId: 'c1', threadId: 't1', direction: 'out', sender: 'bot', text: 'a' },
    { id: 'repl', orgId: 'o1', channelId: 'c1', threadId: 't1', direction: 'out', sender: 'bot', text: 'b', replacesId: 'orig' },
  ])
  await sys.delete(schema.channelMessage).where(eq(schema.channelMessage.id, 'orig'))
  expect((await sys.select({ r: schema.channelMessage.replacesId }).from(schema.channelMessage).where(eq(schema.channelMessage.id, 'repl')))[0]!.r).toBeNull()
})

test('6E2: kind messenger/instagram/zalo_oa nối được; aris_app đọc refresh_expires_at nhưng không sửa', async () => {
  const exp = new Date('2027-02-10T00:00:00Z')
  await sys.insert(schema.channel).values({ id: 'zo1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'zalo_oa', name: 'An Phát CSKH', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(master, 'zo1', { kind: 'zalo_oa', oaId: '4300000001', accessToken: 'a', refreshToken: 'r', accessExpiresAt: exp.toISOString() }), externalRef: '4300000001', refreshExpiresAt: exp })
  await sys.insert(schema.channel).values({ id: 'ms1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'messenger', name: 'An Phát Shop', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(master, 'ms1', { kind: 'messenger', pageId: '1001', pageToken: 'p' }), externalRef: '1001' })
  expect(await as(lan, (tx) => tx.select({ e: schema.channel.refreshExpiresAt }).from(schema.channel).where(eq(schema.channel.id, 'zo1')))).toEqual([{ e: exp }])
  await failsWith(as(lan, (tx) => tx.update(schema.channel).set({ refreshExpiresAt: new Date() }).where(eq(schema.channel.id, 'zo1'))), /permission denied/)
  await failsWith(as(lan, (tx) => tx.update(schema.channel).set({ refreshNoticedAt: new Date() }).where(eq(schema.channel.id, 'zo1'))), /permission denied/)
  await failsWith(sys.update(schema.channel).set({ audience: 'member' }).where(eq(schema.channel.id, 'ms1')), /channel_audience_chk/)
})

test('review Task 1 M4: messenger/instagram/zalo_oa bắt buộc external_ref (NULL lách được chỉ mục chống nối trùng)', async () => {
  for (const kind of ['messenger', 'instagram', 'zalo_oa'] as const) {
    await failsWith(sys.insert(schema.channel).values({ id: `nr-${kind}`, orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind, name: 'x', defaultBotId: 'b1', autoReplyStrangers: true,
      credential: sealChannelCredential(master, `nr-${kind}`, { kind: 'messenger', pageId: '1', pageToken: 'p' }) }), /channel_ref_chk/)
  }
  await failsWith(sys.update(schema.channel).set({ externalRef: null }).where(eq(schema.channel.id, 'ms1')), /channel_ref_chk/)
})

test('6E2: last_inbound_at, free_sent, avatar_file_id đọc được; người trực không sửa được', async () => {
  await sys.insert(schema.channelContact).values({ id: 'k-zo', orgId: 'o1', channelId: 'zo1', externalId: 'u1', displayName: 'Chị Hạnh', lastInboundAt: new Date('2026-11-12T00:00:00Z'), freeSent: 3 })
  expect(await as(lan, (tx) => tx.select({ n: schema.channelContact.freeSent, at: schema.channelContact.lastInboundAt }).from(schema.channelContact).where(eq(schema.channelContact.id, 'k-zo'))))
    .toEqual([{ n: 3, at: new Date('2026-11-12T00:00:00Z') }])
  await failsWith(as(lan, (tx) => tx.update(schema.channelContact).set({ freeSent: 0 }).where(eq(schema.channelContact.id, 'k-zo'))), /permission denied/)
  await failsWith(as(lan, (tx) => tx.update(schema.channelContact).set({ lastInboundAt: new Date() }).where(eq(schema.channelContact.id, 'k-zo'))), /permission denied/)
})

test('6E2: channel_oauth: aris_app không đọc, không ghi', async () => {
  await sys.insert(schema.channelOAuth).values({ id: 'oa1', stateHash: 'h1', provider: 'meta', userId: 'lan', orgId: 'o1', spaceId: 's1', botId: 'b1', expiresAt: new Date(Date.now() + 600_000) })
  await failsWith(as(lan, (tx) => tx.select().from(schema.channelOAuth)), /permission denied/)
  await failsWith(as(lan, (tx) => tx.insert(schema.channelOAuth).values({ id: 'oa2', stateHash: 'h2', provider: 'zalo', userId: 'lan', orgId: 'o1', spaceId: 's1', expiresAt: new Date() })), /permission denied/)
  await failsWith(as(lan, (tx) => tx.delete(schema.channelOAuth)), /permission denied/)
})

test('6E2: file.folder chỉ guest-docs, guest-uploads hoặc null; provider chỉ meta/zalo', async () => {
  await failsWith(sys.execute(sql`update file set folder = 'khac' where id = (select id from file limit 1)`), /file_folder_chk/)
  await failsWith(sys.insert(schema.channelOAuth).values({ id: 'oa3', stateHash: 'h3', provider: 'google', userId: 'lan', orgId: 'o1', spaceId: 's1', expiresAt: new Date() }), /channel_oauth_provider_chk/)
})

test('6E3: phòng khách — người trực của một kênh trong phòng đọc và sửa; người cùng space không trực, quản trị công ty: không thấy', async () => {
  await sys.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Mai' })
  await sys.insert(schema.channel).values({ id: 'cr2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Mai An Phát', defaultBotId: 'b2', autoReplyStrangers: true,
    credential: sealChannelCredential(master, 'cr2', { kind: 'telegram', token: '124:BI-MAT', webhookSecret: 'sec' }), externalRef: '@mai_anphat_bot' })
  await sys.insert(schema.channelRoom).values({ id: 'r1', orgId: 'o1', spaceId: 's1', platform: 'telegram', externalId: '-100777', audience: 'guest', title: 'Khách sỉ An Phát', primaryChannelId: 'cr2' })
  await sys.insert(schema.channelThread).values([
    { id: 'tg1', orgId: 'o1', channelId: 'c1', kind: 'group', externalId: '-100777', title: 'Khách sỉ An Phát', botId: 'b1', state: 'bot', roomId: 'r1' },
    { id: 'tg2', orgId: 'o1', channelId: 'cr2', kind: 'group', externalId: '-100777', title: 'Khách sỉ An Phát', botId: 'b2', state: 'bot', roomId: 'r1' },
  ])
  expect(await as(minh, (tx) => tx.select({ id: schema.channelRoom.id }).from(schema.channelRoom))).toEqual([{ id: 'r1' }])
  expect(await as(thao, (tx) => tx.select({ id: schema.channelRoom.id }).from(schema.channelRoom))).toEqual([])
  expect(await as(quan, (tx) => tx.select({ id: schema.channelRoom.id }).from(schema.channelRoom))).toEqual([])
  // Minh chỉ trực c1 nhưng thấy cả hội thoại của c2 trong cùng phòng (một dòng phòng ở hộp thư) và sửa được cài đặt phòng.
  expect((await as(minh, (tx) => tx.select({ id: schema.channelThread.id }).from(schema.channelThread).where(eq(schema.channelThread.roomId, 'r1')))).map((r) => r.id).sort()).toEqual(['tg1', 'tg2'])
  await as(minh, (tx) => tx.update(schema.channelRoom).set({ listen: 'all', autoPolicy: 'digest', digestHours: 3 }).where(eq(schema.channelRoom.id, 'r1')))
  expect((await sys.select().from(schema.channelRoom).where(eq(schema.channelRoom.id, 'r1')))[0]).toMatchObject({ listen: 'all', autoPolicy: 'digest', digestHours: 3 })
  // Thảo cập nhật: không có dòng nào (RLS), không lỗi.
  expect(await as(thao, (tx) => tx.update(schema.channelRoom).set({ listen: 'mention' }).where(eq(schema.channelRoom.id, 'r1')).returning({ id: schema.channelRoom.id }))).toEqual([])
})

test('6E3: cột hệ thống của phòng không sửa được qua aris_app; bot chính phải là kênh trong phòng; chủ phòng chỉ ở nhóm Thành viên', async () => {
  for (const set of [{ digestDueAt: new Date() }, { digestFails: 0 }, { passCount: 0 }, { arisThreadId: null }, { externalId: 'x' }, { spaceId: 's1' }])
    await failsWith(as(minh, (tx) => tx.update(schema.channelRoom).set(set).where(eq(schema.channelRoom.id, 'r1'))), /permission denied/)
  // Bot chính phải là kênh có hội thoại trong phòng: kênh thật cùng space ngoài phòng (sl1), kênh space khác (c2) đều bị RLS chặn; kênh trong phòng thì được.
  await failsWith(as(minh, (tx) => tx.update(schema.channelRoom).set({ primaryChannelId: 'sl1' }).where(eq(schema.channelRoom.id, 'r1'))), /row-level security/)
  await failsWith(as(minh, (tx) => tx.update(schema.channelRoom).set({ primaryChannelId: 'c2' }).where(eq(schema.channelRoom.id, 'r1'))), /row-level security/)
  expect(await as(minh, (tx) => tx.update(schema.channelRoom).set({ primaryChannelId: 'c1' }).where(eq(schema.channelRoom.id, 'r1')).returning({ id: schema.channelRoom.id }))).toEqual([{ id: 'r1' }])
  await sys.update(schema.channelRoom).set({ primaryChannelId: 'cr2' }).where(eq(schema.channelRoom.id, 'r1'))
  await failsWith(as(lan, (tx) => tx.update(schema.channelRoom).set({ ownerId: 'lan' }).where(eq(schema.channelRoom.id, 'r1'))), /row-level security|channel_room_owner_chk/)
  await failsWith(as(minh, (tx) => tx.insert(schema.channelRoom).values({ id: 'r9', orgId: 'o1', spaceId: 's1', platform: 'telegram', externalId: '-1', audience: 'guest', title: 'x' })), /permission denied/)
  await failsWith(as(lan, (tx) => tx.delete(schema.channelRoom)), /permission denied/)
  await failsWith(as(minh, (tx) => tx.update(schema.channelThread).set({ roomId: null }).where(eq(schema.channelThread.id, 'tg1'))), /permission denied/)
  await failsWith(sys.update(schema.channelRoom).set({ digestHours: 5 }).where(eq(schema.channelRoom.id, 'r1')), /channel_room_digest_chk/)
  await failsWith(sys.insert(schema.channelRoom).values({ id: 'r8', orgId: 'o1', spaceId: 's1', platform: 'messenger', externalId: '-2', audience: 'guest', title: 'x' }), /channel_room_platform_chk/)
  await failsWith(sys.insert(schema.channelRoom).values({ id: 'r7', orgId: 'o1', spaceId: 's1', platform: 'telegram', externalId: '-3', audience: 'member', title: 'x' }), /channel_room_audience_chk/)
})

test('6E3: tin phòng chống trùng (room_id, external_msg_id); người trực thấy tin phòng và người gửi tin phòng, không thấy khách riêng của kênh khác; liên hệ không sửa được qua phòng', async () => {
  await sys.insert(schema.channelContact).values({ id: 'k-r', orgId: 'o1', channelId: 'cr2', externalId: '901', displayName: 'Anh Quân' })
  await sys.insert(schema.channelMessage).values({ id: 'rm1', orgId: 'o1', channelId: 'cr2', threadId: 'tg2', direction: 'in', sender: 'contact', contactId: 'k-r', externalId: '55', roomId: 'r1', externalMsgId: '55' })
  await failsWith(sys.insert(schema.channelMessage).values({ id: 'rm2', orgId: 'o1', channelId: 'c1', threadId: 'tg1', direction: 'in', sender: 'contact', externalId: '55', roomId: 'r1', externalMsgId: '55' }), /channel_message_room_uidx/)
  expect(await as(minh, (tx) => tx.select({ id: schema.channelMessage.id }).from(schema.channelMessage).where(eq(schema.channelMessage.roomId, 'r1')))).toEqual([{ id: 'rm1' }])
  expect(await as(thao, (tx) => tx.select({ id: schema.channelMessage.id }).from(schema.channelMessage).where(eq(schema.channelMessage.roomId, 'r1')))).toEqual([])
  // Người gửi của tin phòng: đọc được. Khách nhắn riêng với kênh cr2 (Minh không trực cr2): không thấy.
  await sys.insert(schema.channelContact).values({ id: 'k-rieng', orgId: 'o1', channelId: 'cr2', externalId: '902', displayName: 'Chị Riêng' })
  await sys.insert(schema.channelThread).values({ id: 'td-rieng', orgId: 'o1', channelId: 'cr2', kind: 'direct', externalId: '902', contactId: 'k-rieng', botId: 'b2' })
  expect((await as(minh, (tx) => tx.select({ id: schema.channelContact.id }).from(schema.channelContact).where(eq(schema.channelContact.channelId, 'cr2')))).map((r) => r.id)).toEqual(['k-r'])
  expect(await as(minh, (tx) => tx.select({ id: schema.channelThread.id }).from(schema.channelThread).where(eq(schema.channelThread.id, 'td-rieng')))).toEqual([])
  // Không sửa liên hệ qua phòng (automated chỉ systemDb ghi; state của kênh khác: không có dòng).
  await failsWith(as(minh, (tx) => tx.update(schema.channelContact).set({ automated: 'manual' }).where(eq(schema.channelContact.id, 'k-r'))), /permission denied/)
  expect(await as(minh, (tx) => tx.update(schema.channelContact).set({ state: 'blocked' }).where(eq(schema.channelContact.id, 'k-r')).returning({ id: schema.channelContact.id }))).toEqual([])
  await failsWith(as(minh, (tx) => tx.update(schema.channelContact).set({ displayName: 'x' }).where(eq(schema.channelContact.id, 'k-r'))), /permission denied/)
  await failsWith(sys.update(schema.channelContact).set({ automated: 'bot' }).where(eq(schema.channelContact.id, 'k-r')), /channel_contact_automated_chk/)
  await failsWith(as(minh, (tx) => tx.update(schema.channelMessage).set({ targetChannelId: 'c1' }).where(eq(schema.channelMessage.id, 'rm1'))), /permission denied/)
  // Người trực chèn tin vào hội thoại phòng: room_id phải đúng phòng của hội thoại; không tự đặt mã tin/đích bot.
  await as(minh, (tx) => tx.insert(schema.channelMessage).values({ id: 'rs1', orgId: 'o1', channelId: 'c1', threadId: 'tg1', direction: 'out', sender: 'staff', staffId: 'minh', roomId: 'r1' }))
  await failsWith(as(minh, (tx) => tx.insert(schema.channelMessage).values({ id: 'rs2', orgId: 'o1', channelId: 'c1', threadId: 't1', direction: 'out', sender: 'staff', staffId: 'minh', roomId: 'r1' })), /row-level security/)
  await failsWith(as(minh, (tx) => tx.insert(schema.channelMessage).values({ id: 'rs3', orgId: 'o1', channelId: 'c1', threadId: 'tg1', direction: 'out', sender: 'staff', staffId: 'minh', roomId: 'r1', targetChannelId: 'cr2' })), /row-level security/)
})

const RM = schema.channelRoom
const setRm = (who: typeof lan, set: Partial<typeof RM.$inferInsert>) => as(who, (tx) => tx.update(RM).set(set).where(eq(RM.id, 'rm')).returning({ id: RM.id }))

test('6E3: phòng Thành viên — "Mọi tin" chỉ người nối bật; chủ phòng không tự bật; người khác không thấy phòng', async () => {
  await sys.insert(schema.channel).values({ id: 'sl2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'slack', name: 'Slack An Phát', defaultBotId: 'b1', autoReplyStrangers: false, audience: 'member',
    credential: sealChannelCredential(master, 'sl2', { kind: 'slack', botToken: 'xoxb-1-aaaaaaaaaaaa', appToken: 'xapp-1-bbbbbbbbbbbb' }), externalRef: 'T1:U-bot' })
  await sys.insert(schema.channelMemberLink).values([{ channelId: 'sl2', externalUserId: 'U-minh', userId: 'minh', orgId: 'o1', email: 'minh@anphat.vn' }, { channelId: 'sl2', externalUserId: 'U-thao', userId: 'thao', orgId: 'o1', email: 'thao@anphat.vn' }])
  await sys.insert(schema.channelRoom).values({ id: 'rm', orgId: 'o1', spaceId: 's1', platform: 'slack', externalId: 'T1:C1', audience: 'member', title: '#kinh-doanh', primaryChannelId: 'sl2', ownerId: 'minh', ownerAcceptedAt: new Date() })
  await sys.insert(schema.channelThread).values({ id: 'ts1', orgId: 'o1', channelId: 'sl2', kind: 'group', externalId: 'C1', title: '#kinh-doanh', botId: 'b1', state: 'bot', roomId: 'rm' })
  // Chủ phòng (không nối kênh nào) sửa cài đặt khác được, bật "Mọi tin" thì không.
  expect(await setRm(minh, { autoPolicy: 'digest' })).toEqual([{ id: 'rm' }])
  await failsWith(setRm(minh, { listen: 'all' }), /Chỉ người nối kênh/)
  expect(await setRm(lan, { listen: 'all' })).toEqual([{ id: 'rm' }])
  // Đã bật rồi: chủ phòng sửa cột khác (kể cả gửi lại listen = 'all') vẫn được; tắt về "Chỉ khi được nhắc" được.
  expect(await setRm(minh, { listen: 'all', digestHours: 3 })).toEqual([{ id: 'rm' }])
  expect(await setRm(minh, { listen: 'mention' })).toEqual([{ id: 'rm' }])
  // systemDb (apps/channels) không bị trigger chặn.
  await sys.update(RM).set({ listen: 'all' }).where(eq(RM.id, 'rm'))
  expect(await as(thao, (tx) => tx.select({ id: RM.id }).from(RM).where(eq(RM.id, 'rm')))).toEqual([])
  expect(await as(quan, (tx) => tx.select({ id: RM.id }).from(RM).where(eq(RM.id, 'rm')))).toEqual([])
})

test('6E3: phòng Thành viên — người nối kênh không phải bot chính sửa được cài đặt (không cần đọc link của chủ phòng)', async () => {
  await sys.insert(schema.channel).values({ id: 'sl3', orgId: 'o1', spaceId: 's1', ownerId: 'thao', kind: 'slack', name: 'Slack Thảo', defaultBotId: 'b1', autoReplyStrangers: false, audience: 'member',
    credential: sealChannelCredential(master, 'sl3', { kind: 'slack', botToken: 'xoxb-1-cccccccccccc', appToken: 'xapp-1-dddddddddddd' }), externalRef: 'T1:U-bot3' })
  await sys.insert(schema.channelThread).values({ id: 'ts3', orgId: 'o1', channelId: 'sl3', kind: 'group', externalId: 'C1', title: '#kinh-doanh', botId: 'b1', state: 'bot', roomId: 'rm' })
  expect(await setRm(thao, { autoPolicy: 'always', instructions: 'x' })).toEqual([{ id: 'rm' }])
  expect(await setRm(thao, { listen: 'mention' })).toEqual([{ id: 'rm' }])
  expect(await setRm(thao, { listen: 'all' })).toEqual([{ id: 'rm' }])
  // Đổi bot chính sang sl3 mà chủ phòng Minh chưa gắn ở sl3: bị chặn (chủ phòng phải gắn ở kênh bot chính).
  await failsWith(setRm(thao, { primaryChannelId: 'sl3' }), /row-level security/)
  await sys.delete(schema.channelThread).where(eq(schema.channelThread.id, 'ts3'))
})

test('6E3: phòng Thành viên — chủ phòng không trao phòng cho người khác', async () => {
  // Thảo đã gắn ở kênh bot chính và ở space (điều kiện chủ phòng hợp lệ đạt), nhưng sau khi đổi Minh không còn quyền sửa → WITH CHECK chặn.
  await failsWith(setRm(minh, { ownerId: 'thao' }), /row-level security/)
  expect((await sys.select({ o: RM.ownerId }).from(RM).where(eq(RM.id, 'rm')))[0]!.o).toBe('minh')
})

test('6E3: phòng Thành viên — người nối đổi chủ phòng: phải gắn tài khoản ở kênh bot chính và còn ở space (từng lý do)', async () => {
  await sys.insert(schema.user).values({ id: 'hoa', name: 'hoa', email: 'hoa@anphat.vn' })
  await sys.insert(schema.member).values({ id: 'm5', organizationId: 'o1', userId: 'hoa', role: 'member' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'hoa', orgId: 'o1', role: 'member' })
  // Hoa ở space nhưng chưa gắn tài khoản: chặn.
  await failsWith(setRm(lan, { ownerId: 'hoa' }), /row-level security/)
  // Quân gắn tài khoản nhưng không ở space: chặn.
  await sys.insert(schema.channelMemberLink).values({ channelId: 'sl2', externalUserId: 'U-quan', userId: 'quan', orgId: 'o1', email: 'quan@anphat.vn' })
  await failsWith(setRm(lan, { ownerId: 'quan' }), /row-level security/)
  // Thảo gắn tài khoản và ở space: được; Minh không còn thấy phòng, Thảo thấy.
  expect(await setRm(lan, { ownerId: 'thao' })).toEqual([{ id: 'rm' }])
  expect(await as(minh, (tx) => tx.select({ id: RM.id }).from(RM).where(eq(RM.id, 'rm')))).toEqual([])
  expect(await as(thao, (tx) => tx.select({ id: RM.id }).from(RM).where(eq(RM.id, 'rm')))).toEqual([{ id: 'rm' }])
})

test('6E3 review: WITH CHECK xét dòng sau khi sửa — chủ phòng không bỏ trống chủ phòng; người nối vẫn được', async () => {
  // Chủ phòng đã nhận (chưa nhận thì không sửa được phòng nào — USING lọc hết dòng).
  await sys.update(schema.channelRoom).set({ ownerId: 'minh', ownerAcceptedAt: new Date() }).where(eq(schema.channelRoom.id, 'rm'))
  await failsWith(as(minh, (tx) => tx.update(schema.channelRoom).set({ ownerId: null }).where(eq(schema.channelRoom.id, 'rm'))), /row-level security/)
  expect(await as(lan, (tx) => tx.update(schema.channelRoom).set({ ownerId: null }).where(eq(schema.channelRoom.id, 'rm')).returning({ id: schema.channelRoom.id }))).toEqual([{ id: 'rm' }])
})
