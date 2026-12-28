import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, owner: ReturnType<typeof rpcClient>, member: ReturnType<typeof rpcClient>, other: ReturnType<typeof rpcClient>
let ownerSpace: string
beforeAll(async () => {
  api = await startTestApi()
  owner = rpcClient(api, await api.signUp('chu@anphat.vn', 'Chủ'))
  await owner.members.invite({ email: 'nv@anphat.vn', role: 'member' })
  member = rpcClient(api, await api.signUp('nv@anphat.vn', 'Nhân viên'))
  other = rpcClient(api, await api.signUp('b@khac.vn', 'Khác'))
  ownerSpace = (await owner.spaces.list({}))[0]!.id
})
afterAll(async () => { await api?.close() })

const item = (i: number) => ({ question: `Câu ${i}?`, expected: `Đáp ${i}`, keywords: ['a', 'b'] })
const all = { all: true, spaceIds: [], departmentIds: [] }

test('facts CRUD + check đặt queued; vượt 200 BAD_REQUEST; member không sửa dữ kiện bộ công ty', async () => {
  const col = await owner.kb.create({ spaceId: ownerSpace, name: 'Sổ tay' })
  const { ids } = await owner.kb.facts.add({ collectionId: col.id, items: [item(1), item(2)] })
  expect(ids).toHaveLength(2)
  const list = await owner.kb.facts.list({ collectionId: col.id })
  expect(list.map((f) => f.question)).toEqual(['Câu 1?', 'Câu 2?'])
  expect(list[0]).toMatchObject({ status: 'unchecked', keywords: ['a', 'b'] })
  await owner.kb.facts.update({ id: ids[0]!, expected: 'Đáp mới' })
  expect((await owner.kb.facts.list({ collectionId: col.id }))[0]!.expected).toBe('Đáp mới')
  expect(await owner.kb.facts.check({ collectionId: col.id })).toEqual({ queued: 2 })
  expect(await owner.kb.facts.check({ collectionId: col.id })).toEqual({ queued: 0 })
  expect((await owner.kb.facts.list({ collectionId: col.id })).every((f) => f.status === 'queued')).toBe(true)
  await owner.kb.facts.delete({ id: ids[1]! })
  expect(await owner.kb.facts.list({ collectionId: col.id })).toHaveLength(1)
  await expect(owner.kb.facts.add({ collectionId: col.id, items: Array.from({ length: 200 }, (_, i) => item(i)) })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(owner.kb.facts.add({ collectionId: col.id, items: Array.from({ length: 201 }, (_, i) => item(i)) })).rejects.toThrow()
  await expect(other.kb.facts.list({ collectionId: col.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(other.kb.facts.update({ id: ids[0]!, question: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })

  const org = await owner.admin.kb.create({ name: 'Quy chế', scope: all })
  const r = await owner.admin.kb.factsAdd({ collectionId: org.id, items: [item(1)] })
  expect((await member.kb.facts.list({ collectionId: org.id })).map((f) => f.id)).toEqual(r.ids)
  expect(await owner.admin.kb.facts({ collectionId: org.id })).toHaveLength(1)
  await expect(member.kb.facts.add({ collectionId: org.id, items: [item(2)] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(member.kb.facts.update({ id: r.ids[0]!, question: 'x' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(member.kb.facts.delete({ id: r.ids[0]! })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(member.kb.facts.check({ collectionId: org.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(member.admin.kb.factsAdd({ collectionId: org.id, items: [item(2)] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await owner.admin.kb.factsCheck({ collectionId: org.id, ids: r.ids })).toEqual({ queued: 1 })
  await owner.admin.kb.factsUpdate({ id: r.ids[0]!, question: 'Sửa?' })
  await owner.admin.kb.factsDelete({ id: r.ids[0]! })
  expect(await owner.admin.kb.facts({ collectionId: org.id })).toHaveLength(0)
  // Đường quản trị chỉ nhận bộ công ty.
  const sp = (await owner.kb.facts.add({ collectionId: col.id, items: [item(9)] })).ids
  await expect(owner.admin.kb.facts({ collectionId: col.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(owner.admin.kb.factsAdd({ collectionId: col.id, items: [item(1)] })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(owner.admin.kb.factsCheck({ collectionId: col.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(owner.admin.kb.factsUpdate({ id: sp[0]!, question: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(owner.admin.kb.factsDelete({ id: sp[0]! })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('trySearch truyền filter cho runtime và trả { hits, reranked }', async () => {
  await owner.kb.create({ spaceId: ownerSpace, name: 'Tìm' })
  const rt = api.deps.runtime
  const orig = rt.kbSearch
  rt.kbSearch = async (p) => { runtimeCalls(api).push(['kbSearch', p]); return { hits: [], reranked: true } }
  try {
    runtimeCalls(api).length = 0
    const r = await owner.kb.trySearch({ spaceId: ownerSpace, query: 'nghỉ phép', sources: ['Quy Chế'], updatedAfter: '2026-01-31' })
    expect(r).toEqual({ hits: [], reranked: true })
    expect(runtimeCalls(api).find((c) => c[0] === 'kbSearch')![1].filter).toEqual({ titleLike: ['quy che'], updatedAfter: '2026-01-31' })
    await expect(owner.kb.trySearch({ spaceId: ownerSpace, query: 'x', updatedAfter: '31/01/2026' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('Bộ lọc không hợp lệ') })
  } finally { rt.kbSearch = orig }
  expect(await owner.kb.trySearch({ spaceId: ownerSpace, query: 'x' })).toEqual({ hits: [], reranked: null })
})

test('setRerank cần Model phụ; owner bật được; member FORBIDDEN', async () => {
  const orgId = (await owner.me.get()).org.id
  await expect(owner.admin.kbEmbedding.setRerank({ on: true })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Cần chọn Model phụ trước' })
  expect(await owner.admin.kbEmbedding.setRerank({ on: false })).toMatchObject({ rerank: false, helperModel: null })
  await api.deps.systemDb.insert(schema.orgPolicy).values({ orgId, helperModel: 'cred/m' }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel: 'cred/m' } })
  expect(await owner.admin.kbEmbedding.setRerank({ on: true })).toMatchObject({ rerank: true, helperModel: 'cred/m' })
  expect((await owner.admin.kbEmbedding.get({})).rerank).toBe(true)
  const a = await api.deps.systemDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.action, 'org.kb_rerank'))
  expect(a.length).toBeGreaterThan(0)
  await expect(member.admin.kbEmbedding.setRerank({ on: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})
