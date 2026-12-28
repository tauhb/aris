// Việc 4: thùng rác tệp: ai xoá được, ai thấy và khôi phục được, tệp đã xoá không tải được.
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { putFile, schema, withTenant } from '@aris/db'
import { rpcClient, seedCredential, startTestApi, type TestApi } from './helpers.ts'

type Who = 'admin' | 'owner' | 'sender' | 'other' | 'outsider'
let api: TestApi, botId: string, orgId: string
const cookies = {} as Record<Who, string>, ids = {} as Record<Who, string>, rpc = {} as Record<Who, ReturnType<typeof rpcClient>>

beforeAll(async () => {
  api = await startTestApi()
  cookies.admin = await api.signUp('a@anphat.vn', 'Quản trị'); cookies.outsider = await api.signUp('b@khac.vn', 'Ngoài')
  rpc.admin = rpcClient(api, cookies.admin); rpc.outsider = rpcClient(api, cookies.outsider)
  const me = await rpc.admin.me.get(); orgId = me.org.id; ids.admin = me.user.id
  const spaceId = (await rpc.admin.spaces.create({ name: 'Phòng Kho' })).id
  for (const who of ['owner', 'sender', 'other'] as const) {
    await rpc.admin.members.invite({ email: `${who}@anphat.vn`, role: 'member' })
    cookies[who] = await api.signUp(`${who}@anphat.vn`, who)
    rpc[who] = rpcClient(api, cookies[who]); ids[who] = (await rpc[who].me.get()).user.id
    await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: ids[who], orgId, role: 'member' })
  }
  botId = 'b-kho'
  await seedCredential(api, { id: 'c', orgId, ownerId: ids.admin, models: ['m'] })
  await api.deps.systemDb.insert(schema.bot).values({ id: botId, orgId, spaceId, ownerId: ids.owner, name: 'Kho', modelProvider: 'c', modelId: 'm' })
})
afterAll(async () => { await api?.close() })

const seed = async (name: string, by: Who | null, folder?: 'guest-docs' | 'guest-uploads') =>
  (await withTenant(api.deps.appDb, { userId: ids.owner, orgId }, (tx) => putFile(tx, api.deps.env.masterKey, { botId, name, mime: 'text/plain', data: Buffer.from(name), createdBy: by ? ids[by] : null, folder }))).id
const call = (who: Who, path: string, method: string) => api.request(`/api/files/${path}`, { method, headers: { cookie: cookies[who], origin: 'http://localhost:3100' } })
const del = async (who: Who, id: string) => (await call(who, id, 'DELETE')).status
const restore = async (who: Who, id: string) => (await call(who, `${id}/restore`, 'POST')).status
const trashOf = async (who: Who) => (await rpc[who].files.trash({ botId })).items.map((f) => f.name).sort()

test('quyền xoá: người gửi, chủ bot, quản trị; người khác cùng space 403; công ty khác 404', async () => {
  const mine = await seed('cua-sender.txt', 'sender'), byBot = await seed('bot-gui.txt', null), doc = await seed('tai-lieu.txt', 'owner', 'guest-docs'), guest = await seed('khach.txt', null, 'guest-uploads')
  expect([await del('other', mine), await del('other', byBot), await del('other', doc), await del('sender', byBot), await del('sender', doc)]).toEqual([403, 403, 403, 403, 403])
  expect(await del('outsider', mine)).toBe(404)
  expect(await del('admin', guest)).toBe(404)
  expect(await rpc.sender.files.states({ ids: [mine, byBot] })).toEqual([{ id: mine, state: 'ok', canDelete: true, canRestore: false }, { id: byBot, state: 'ok', canDelete: false, canRestore: false }])
  expect([await del('sender', mine), await del('owner', byBot), await del('owner', doc)]).toEqual([200, 200, 200])
  expect(await del('sender', mine)).toBe(404)
  expect(await del('admin', await seed('quan-tri-xoa.txt', 'sender'))).toBe(200)
})

test('thùng rác: người đã xoá thấy tệp của mình; chủ bot và quản trị thấy thêm tệp bot gửi, không thấy tên tệp người khác tự xoá', async () => {
  expect(await trashOf('sender')).toEqual(['cua-sender.txt'])
  expect(await trashOf('other')).toEqual([])
  expect(await trashOf('owner')).toEqual(['bot-gui.txt', 'tai-lieu.txt'])
  expect(await trashOf('admin')).toEqual(['bot-gui.txt', 'quan-tri-xoa.txt', 'tai-lieu.txt'])
  await expect(rpc.outsider.files.trash({ botId })).rejects.toThrow()
  expect((await rpc.sender.files.list({ botId })).items).toEqual([])
  expect((await rpc.owner.files.list({ botId, folder: 'guest-docs' })).items).toEqual([])
})

test('đang trong thùng rác: không tải, không Range, không gửi được; khôi phục đúng người thì được lại', async () => {
  const id = await seed('bao-gia.txt', 'sender')
  expect(await del('admin', id)).toBe(200)
  for (const who of ['admin', 'owner', 'sender'] as const) expect((await call(who, id, 'GET')).status).toBe(404)
  expect((await api.request(`/api/files/${id}`, { headers: { cookie: cookies.sender, range: 'bytes=0-1' } })).status).toBe(404)
  await expect(rpc.sender.threads.send({ botId, text: '', fileIds: [id], clientNonce: 'x-1' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await rpc.sender.files.states({ ids: [id, 'khong-co'] })).toEqual([{ id, state: 'trashed', canDelete: false, canRestore: false }, { id: 'khong-co', state: 'gone', canDelete: false, canRestore: false }])
  expect(await rpc.outsider.files.states({ ids: [id] })).toEqual([{ id, state: 'gone', canDelete: false, canRestore: false }])
  // Người gửi không khôi phục được tệp mà quản trị đã xoá.
  expect([await restore('sender', id), await restore('other', id), await restore('owner', id), await restore('outsider', id)]).toEqual([404, 404, 404, 404])
  expect(await restore('admin', id)).toBe(200)
  expect((await call('sender', id, 'GET')).status).toBe(200)
  const [row] = await api.deps.systemDb.select().from(schema.file).where(eq(schema.file.id, id))
  expect([row!.deletedAt, row!.deletedBy]).toEqual([null, null])
  expect(await del('sender', id)).toBe(200)
  expect(await restore('sender', id)).toBe(200)
})

const raw = (who: Who, name: string, type = 'text/plain') => api.request('/api/files/upload', { method: 'POST', headers: { cookie: cookies[who], origin: 'http://localhost:3100', 'content-type': type, 'x-bot-id': botId, 'x-file-size': '2', 'x-file-name': encodeURIComponent(name) }, body: 'ab' })
const rowOf = async (id: string) => (await api.deps.systemDb.select().from(schema.file).where(eq(schema.file.id, id)))[0]

test('tệp đính kèm chưa gửi: chính người tải bỏ được thì xoá hẳn; đã gửi vào tin, của người khác, tệp thường thì không', async () => {
  const up = async (name: string) => ((await (await raw('sender', name)).json()) as { id: string }).id
  const [drop, sent] = [await up('bo.txt'), await up('gui.txt')]
  expect((await rowOf(drop))!.unsent).toBe(true)
  await rpc.sender.threads.send({ botId, text: '', fileIds: [sent], clientNonce: 'n-unsent' })
  expect((await rowOf(sent))!.unsent).toBe(false)
  expect([(await call('other', `${drop}/unsent`, 'DELETE')).status, (await call('outsider', `${drop}/unsent`, 'DELETE')).status]).toEqual([404, 404])
  expect((await call('sender', `${sent}/unsent`, 'DELETE')).status).toBe(404)
  expect((await call('sender', `${await seed('thuong.txt', 'sender')}/unsent`, 'DELETE')).status).toBe(404)
  expect((await call('sender', `${drop}/unsent`, 'DELETE')).status).toBe(200)
  expect(await rowOf(drop)).toBeUndefined()
})

test('tên có NUL ra 400; mime kèm tham số vẫn xét phần trước dấu chấm phẩy; states không nói gì về tệp khách gửi', async () => {
  expect((await raw('sender', 'a\0.txt')).status).toBe(400)
  const svg = ((await (await raw('sender', 'a.svg', 'image/svg+xml; charset=utf-8')).json()) as { id: string }).id
  expect((await call('sender', svg, 'GET')).headers.get('content-disposition')).toContain('attachment')
  const form = new FormData(); form.set('botId', botId); form.set('folder', 'guest-docs'); form.set('file', new File(['x'], 'a.txt', { type: 'text/plain; charset=utf-8' }))
  expect((await api.request('/api/files', { method: 'POST', headers: { cookie: cookies.owner, origin: 'http://localhost:3100' }, body: form })).status).toBe(201)
  const guest = await seed('khach-2.txt', null, 'guest-uploads')
  expect(await rpc.admin.files.states({ ids: [guest] })).toEqual([{ id: guest, state: 'gone', canDelete: false, canRestore: false }])
})
