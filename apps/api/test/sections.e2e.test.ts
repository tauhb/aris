import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let owner: ReturnType<typeof rpcClient>, bao: ReturnType<typeof rpcClient>, khac: ReturnType<typeof rpcClient>
let spaceId: string, otherSpaceId: string, ownerBotId: string, baoBotId: string

beforeAll(async () => {
  api = await startTestApi()
  owner = rpcClient(api, await api.signUp('owner@anphat.vn', 'Minh Anh'))
  await owner.members.invite({ email: 'bao@anphat.vn', role: 'member' })
  bao = rpcClient(api, await api.signUp('bao@anphat.vn', 'Phạm Quốc Bảo'))
  khac = rpcClient(api, await api.signUp('khac@khac.vn', 'Người Khác'))
  spaceId = (await owner.spaces.create({ name: 'Kế toán' })).id
  otherSpaceId = (await owner.spaces.create({ name: 'Space khác' })).id
  const baoUser = (await bao.me.get()).user.id
  // Bảo là member của space Kế toán (không phải space khác).
  const [{ orgId }] = await api.deps.systemDb.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: baoUser, orgId, role: 'member' })
  ownerBotId = (await owner.bots.create({ spaceId, name: 'Tín' })).id
  baoBotId = (await bao.bots.create({ spaceId, name: 'Hà' })).id
})
afterAll(async () => { await api?.close() })

test('thành viên tạo section và chuyển bot của mình; bots.list trả sectionId, fleetEnabled, parent', async () => {
  const before = (await bao.bots.list({ spaceId })).find((b) => b.id === baoBotId)!
  expect(before).toMatchObject({ sectionId: null, fleetEnabled: false, parent: null })
  const sec = await bao.sections.create({ spaceId, name: 'Công nợ' })
  expect(sec).toMatchObject({ name: 'Công nợ', spaceId })
  expect((await owner.sections.list({ spaceId })).map((s) => s.name)).toEqual(['Công nợ'])
  await bao.bots.setSection({ id: baoBotId, sectionId: sec.id })
  expect((await bao.bots.list({ spaceId })).find((b) => b.id === baoBotId)!.sectionId).toBe(sec.id)
  await bao.bots.setSection({ id: baoBotId, sectionId: null })
  expect((await bao.bots.list({ spaceId })).find((b) => b.id === baoBotId)!.sectionId).toBeNull()
})

test('member không phải chủ bot gọi bots.setSection bị FORBIDDEN', async () => {
  const sec = (await owner.sections.list({ spaceId }))[0]
  await expect(bao.bots.setSection({ id: ownerBotId, sectionId: sec.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('member gọi sections.rename và sections.remove bị FORBIDDEN; owner thì được', async () => {
  const sec = (await owner.sections.list({ spaceId }))[0]
  await expect(bao.sections.remove({ id: sec.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(bao.sections.rename({ id: sec.id, name: 'Đổi' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const renamed = await owner.sections.rename({ id: sec.id, name: 'Công nợ phải thu' })
  expect(renamed.name).toBe('Công nợ phải thu')
  const tmp = await owner.sections.create({ spaceId, name: 'Tạm' })
  await owner.bots.setSection({ id: ownerBotId, sectionId: tmp.id })
  await owner.sections.remove({ id: tmp.id })
  expect((await owner.bots.list({ spaceId })).find((b) => b.id === ownerBotId)!.sectionId).toBeNull()
  expect((await owner.sections.list({ spaceId })).map((s) => s.name)).toEqual(['Công nợ phải thu'])
})

test('section của space khác truyền vào setSection bị NOT_FOUND', async () => {
  const other = await owner.sections.create({ spaceId: otherSpaceId, name: 'Ở đâu đó' })
  await expect(owner.bots.setSection({ id: ownerBotId, sectionId: other.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(owner.bots.setSection({ id: ownerBotId, sectionId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('tên trùng trả CONFLICT, tên rỗng trả BAD_REQUEST', async () => {
  await expect(owner.sections.create({ spaceId, name: 'công nợ phải thu' })).rejects.toMatchObject({ code: 'CONFLICT' })
  await expect(owner.sections.create({ spaceId, name: '   ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('người ngoài space không thấy và không tạo được section', async () => {
  await expect(khac.sections.list({ spaceId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(khac.sections.create({ spaceId, name: 'Xâm nhập' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('parent là bot cha chưa lưu trữ, bots.update cũng trả parent', async () => {
  const [child] = await api.deps.systemDb.insert(schema.bot).values({ orgId: (await owner.me.get()).org.id, spaceId, ownerId: (await owner.me.get()).user.id, name: 'Con', mascot: 'tron', createdByBotId: ownerBotId }).returning()
  const item = (await owner.bots.list({ spaceId })).find((b) => b.id === child.id)!
  expect(item.parent).toMatchObject({ id: ownerBotId, name: 'Tín' })
  const upd = await owner.bots.update({ id: child.id, patch: { description: 'x' } })
  expect(upd.parent).toMatchObject({ id: ownerBotId })
})
