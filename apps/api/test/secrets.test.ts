import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

const VALUE = `LEAK-${randomBytes(8).toString('hex')}`
let api: TestApi, ownerCookie: string, baoCookie: string, spaceId: string, orgId: string, botId: string

beforeAll(async () => {
  api = await startTestApi()
  ownerCookie = await api.signUp('owner@anphat.vn', 'Minh Anh')
  const owner = rpcClient(api, ownerCookie)
  spaceId = (await owner.spaces.list())[0].id
  orgId = (await owner.me.get()).org.id
  botId = (await owner.bots.list({ spaceId }))[0].id
  await owner.members.invite({ email: 'bao@anphat.vn', role: 'member' })
  baoCookie = await api.signUp('bao@anphat.vn', 'Phạm Quốc Bảo')
  const [u] = await api.deps.systemDb.select().from(schema.user).where(eq(schema.user.email, 'bao@anphat.vn'))
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: u.id, orgId, role: 'member' })
})
afterAll(async () => { await api?.close() })

test('tạo theo kiểu: kiểm origin, header, login; danh sách không có giá trị', async () => {
  const owner = rpcClient(api, ownerCookie)
  await expect(owner.secrets.create({ spaceId, name: 'api/khong-origin', kind: 'bearer', value: VALUE })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(owner.secrets.create({ spaceId, name: 'api/http', kind: 'bearer', origins: ['http://a.vn'], value: VALUE })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await owner.secrets.create({ spaceId, name: 'api/token', kind: 'bearer', origins: ['https://api.anphat.vn:443'], botId, value: VALUE })
  await owner.secrets.create({ spaceId, name: 'ncc/dang-nhap', kind: 'login', origins: ['https://ncc.anphat.vn'], fields: [{ label: 'Email', value: 'kt@anphat.vn' }, { label: 'Mật khẩu', value: VALUE }] })
  const { items } = await owner.secrets.list({ spaceId })
  expect(items.find((i) => i.name === 'api/token')).toMatchObject({ kind: 'bearer', origins: ['https://api.anphat.vn'], bot: { id: botId }, canDelete: true, canReveal: true })
  expect(items.find((i) => i.name === 'ncc/dang-nhap')).toMatchObject({ kind: 'login', bot: null, twoFactor: false })
  await owner.secrets.create({ spaceId, name: 'ncc/2-lop', kind: 'login', origins: ['https://ncc.anphat.vn'], fields: [{ label: 'Email', value: 'kt@anphat.vn' }, { label: 'Mã 2 lớp', type: 'totp', value: 'JBSWY3DPEHPK3PXP' }] })
  await expect(owner.secrets.create({ spaceId, name: 'ncc/hotp', kind: 'login', origins: ['https://ncc.anphat.vn'], fields: [{ label: 'Mã 2 lớp', type: 'totp', value: 'otpauth://hotp/X?secret=JBSWY3DPEHPK3PXP&counter=1' }] }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Mã kiểu bộ đếm không dùng chung được với app của bạn' })
  expect((await owner.secrets.list({ spaceId })).items.find((i) => i.name === 'ncc/2-lop')).toMatchObject({ twoFactor: true })
  expect(JSON.stringify(items)).not.toContain(VALUE)
})

test('quyền: thành viên thường không gắn được bot của người khác, không xoá được bí mật người khác, xoá được của mình', async () => {
  const bao = rpcClient(api, baoCookie)
  await expect(bao.secrets.create({ spaceId, name: 'bao/gan-bot', kind: 'text', botId, value: VALUE })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(bao.secrets.create({ spaceId, name: 'api/token', kind: 'text', value: VALUE })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const { items } = await bao.secrets.list({ spaceId })
  const other = items.find((i) => i.name === 'api/token')!
  expect(other).toMatchObject({ canDelete: false, canReveal: false })
  await expect(bao.secrets.delete({ id: other.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const mine = await bao.secrets.create({ spaceId, name: 'bao/rieng', kind: 'env', envName: 'BAO_KEY', value: VALUE })
  await bao.secrets.delete({ id: mine.id })
  expect((await bao.secrets.list({ spaceId })).items.some((i) => i.id === mine.id)).toBe(false)
})

test('reveal: chưa xác nhận lại thì bị từ chối; auth.reauth sai mật khẩu bị từ chối, đúng thì xem được', async () => {
  const owner = rpcClient(api, ownerCookie)
  const id = (await owner.secrets.list({ spaceId })).items.find((i) => i.name === 'api/token')!.id
  await expect(owner.secrets.reveal({ id })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', data: { reauth: true } })
  await expect(owner.auth.reauth({ password: 'sai-mat-khau-123' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  await expect(owner.secrets.reveal({ id })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
  await owner.auth.reauth({ password: 'mat-khau-dai-123' })
  expect((await owner.secrets.reveal({ id })).value === VALUE).toBe(true)
})

test('provide save=false: chuyển runtime, API không ghi DB; decline chuyển runtime', async () => {
  const owner = rpcClient(api, ownerCookie)
  const before = (await api.deps.systemDb.select().from(schema.secret)).length
  await owner.secrets.provide({ botId, cardId: 'c1', save: false, values: { value: VALUE } })
  expect((await api.deps.systemDb.select().from(schema.secret)).length).toBe(before)
  expect(runtimeCalls(api).find(([k]) => k === 'internal secrets/provide')?.[1]).toMatchObject({ cardId: 'c1', save: false, values: { value: VALUE } })
  await owner.secrets.decline({ botId, cardId: 'c2' })
  expect(runtimeCalls(api).find(([k]) => k === 'internal secrets/decline')?.[1]).toMatchObject({ cardId: 'c2' })
  const la = rpcClient(api, await api.signUp('la@khac.vn', 'Người lạ'))
  await expect(la.secrets.provide({ botId, cardId: 'c1', save: false, values: { value: VALUE } })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('bí mật gắn bot đã xoá: vẫn còn, không lộ tên bot đã xoá, không thành của mọi bot', async () => {
  const owner = rpcClient(api, ownerCookie)
  const gone = await owner.bots.create({ spaceId, name: 'Kho Cũ Đã Xoá' })
  await owner.secrets.create({ spaceId, name: 'kho/cu', kind: 'text', botId: gone.id, value: VALUE })
  await owner.bots.remove({ id: gone.id, memory: 'delete' })
  const items = (await owner.secrets.list({ spaceId })).items
  expect(items.find((i) => i.name === 'kho/cu')?.bot).toEqual({ id: gone.id, name: 'bot đã xoá', mascot: null })
  expect(JSON.stringify(items)).not.toContain('Kho Cũ Đã Xoá')
})
