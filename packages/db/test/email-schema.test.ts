import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, sealChannelCredential, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
const failsWith = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (v: unknown) => v as { cause?: { message?: string } })
  expect(e, 'phải lỗi').not.toBeNull()
  expect(String(e?.cause?.message ?? e)).toMatch(re)
}
const emailCred = (id: string) => sealChannelCredential(master, id, {
  kind: 'email', address: 'hotro@anphat.vn', username: 'hotro@anphat.vn', password: 'mat-khau-ung-dung', provider: 'other',
  imap: { host: 'imap.anphat.vn', port: 993, secure: 'tls' }, smtp: { host: 'smtp.anphat.vn', port: 587, secure: 'starttls' }, sentFolder: null,
})
const mail = (messageId: string, over: Partial<typeof schema.channelMail.$inferInsert> = {}) =>
  ({ messageId, orgId: 'o1', channelId: 'e1', threadId: 'et1', rfcId: '<a@x>', fromAddr: 'a@x.vn', folder: 'inbox', ...over })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values({ id: 'lan', name: 'lan', email: 'lan@anphat.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Bán hàng', ownerId: 'lan' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.channel).values({ id: 'e1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'email', name: 'Hỗ trợ', autoReplyStrangers: true,
    credential: emailCred('e1'), externalRef: 'hotro@anphat.vn', mailAliases: ['sales@anphat.vn'], signature: 'Hỗ trợ An Phát' })
  await sys.insert(schema.channelThread).values({ id: 'et1', orgId: 'o1', channelId: 'e1', kind: 'direct', externalId: 'a@x.vn' })
  await sys.insert(schema.channelMessage).values(['m1', 'm2'].map((id) => ({ id, orgId: 'o1', channelId: 'e1', threadId: 'et1', direction: 'in', sender: 'contact' })))
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('kênh nhận kind email kèm chữ ký và alias, từ chối kind lạ', async () => {
  const [c] = await sys.select().from(schema.channel).where(eq(schema.channel.id, 'e1'))
  expect(c).toMatchObject({ kind: 'email', mailAliases: ['sales@anphat.vn'], signature: 'Hỗ trợ An Phát' })
  await failsWith(sys.insert(schema.channel).values({ id: 'f1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'fax', name: 'Fax', autoReplyStrangers: true, credential: 'x' }), /channel_kind_chk/)
})

test('channel_mail: (channel_id, rfc_id) duy nhất, folder hợp lệ, mặc định mảng rỗng', async () => {
  await sys.insert(schema.channelMail).values(mail('m1'))
  const [r] = await sys.select().from(schema.channelMail).where(eq(schema.channelMail.messageId, 'm1'))
  expect(r).toMatchObject({ refs: [], toAddrs: [], ccAddrs: [], ccOnly: false })
  await failsWith(sys.insert(schema.channelMail).values(mail('m2')), /channel_mail_rfc_uidx/)
  await failsWith(sys.insert(schema.channelMail).values(mail('m2', { rfcId: '<b@x>', folder: 'spam' })), /channel_mail_folder_chk/)
})

test('channel_mail_cursor: khoá (kênh, thư mục)', async () => {
  const row = { channelId: 'e1', folder: 'inbox', uidvalidity: 1700000000, lastUid: 42 }
  await sys.insert(schema.channelMailCursor).values(row)
  await failsWith(sys.insert(schema.channelMailCursor).values(row), /channel_mail_cursor_channel_id_folder_pk/)
})

test('channel_mail_cursor: folder chỉ nhận tên logic inbox/sent', async () => {
  await failsWith(sys.insert(schema.channelMailCursor).values({ channelId: 'e1', folder: 'INBOX', uidvalidity: 1, lastUid: 1 }), /channel_mail_cursor_folder_chk/)
})

test('channel_handoff nhận cc_only, no_reply, mail_cap', async () => {
  for (const [i, reason] of (['cc_only', 'no_reply', 'mail_cap'] as const).entries()) {
    await sys.insert(schema.channelHandoff).values({ id: `h${i}`, orgId: 'o1', channelId: 'e1', threadId: 'et1', reason, source: 'system' })
    await sys.update(schema.channelHandoff).set({ closedAt: new Date() }).where(eq(schema.channelHandoff.id, `h${i}`))
  }
  await failsWith(sys.insert(schema.channelHandoff).values({ orgId: 'o1', channelId: 'e1', threadId: 'et1', reason: 'la', source: 'system' }), /channel_handoff_chk/)
})
