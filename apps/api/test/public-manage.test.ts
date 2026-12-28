// apps/api/test/public-manage.test.ts
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { issueKey, rpcClient, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, cookieA: string
let spaceId: string, otherSpace: string, kRun: string, kManage: string

const TEAM = `---
format: aris.team
version: 1
name: Đội thử
bots:
  - name: Hà
    models: ["model.test/m-1"]
  - name: Vy
---
## Bot: Hà
### Chỉ dẫn
Chăm khách.

## Bot: Vy
`
const send = async (method: string, path: string, key: string, body?: unknown) => {
  const r = await api.request(path, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, body: await r.json() }
}

beforeAll(async () => {
  api = await startTestApi()
  cookieA = await api.signUp('a@anphat.vn', 'Minh Anh'); a = rpcClient(api, cookieA)
  const me = await a.me.get()
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  otherSpace = (await a.spaces.create({ name: 'Khác' })).id
  await seedCredential(api, { id: 'cred-1', orgId: me.org.id, ownerId: me.user.id, models: ['m-1'] })
  kRun = await issueKey(api, cookieA, { spaceId, level: 'run' })
  kManage = await issueKey(api, cookieA, { spaceId, level: 'manage' })
})
afterAll(async () => { await api?.close() })

test('khoá run không tạo bot (403); manage tạo bot ở chế độ Hỏi, fleet tắt', async () => {
  expect((await send('POST', '/v1/bots', kRun, { name: 'X' })).status).toBe(403)
  const r = await send('POST', '/v1/bots', kManage, { name: 'Tín', instructions: 'Soạn báo giá.', model: { credentialId: 'cred-1', modelId: 'm-1' } })
  expect(r.status).toBe(201)
  expect(r.body).toMatchObject({ name: 'Tín', approvalMode: 'ask', instructions: 'Soạn báo giá.', model: { credentialId: 'cred-1', modelId: 'm-1' } })
  const [row] = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, r.body.id))
  expect(row!.fleetEnabled).toBe(false)
})

test('PATCH bot đổi chỉ dẫn và model; không nhận fleetEnabled hay approvalMode', async () => {
  const id = (await send('POST', '/v1/bots', kManage, { name: 'Lan' })).body.id
  expect((await send('PATCH', `/v1/bots/${id}`, kManage, { instructions: 'Xưng em.' })).body.instructions).toBe('Xưng em.')
  expect((await send('PATCH', `/v1/bots/${id}`, kManage, { model: { credentialId: 'cred-1', modelId: 'm-1' } })).body.model).toEqual({ credentialId: 'cred-1', modelId: 'm-1' })
  expect((await send('PATCH', `/v1/bots/${id}`, kManage, { fleetEnabled: true })).status).toBe(400)
  expect((await send('PATCH', `/v1/bots/${id}`, kManage, { approvalMode: 'never' })).status).toBe(400)
})

test('bot space khác: PATCH, tạo việc đều 404', async () => {
  const other = (await a.bots.create({ spaceId: otherSpace, name: 'Ngoài' })).id
  expect((await send('PATCH', `/v1/bots/${other}`, kManage, { instructions: 'x' })).status).toBe(404)
  expect((await send('POST', '/v1/tasks', kManage, { botId: other, title: 'x' })).status).toBe(404)
})

test('việc: tạo, sửa, đánh dấu xong', async () => {
  const botId = (await send('POST', '/v1/bots', kManage, { name: 'Việc' })).body.id
  const t = await send('POST', '/v1/tasks', kManage, { botId, title: 'Gọi khách ABC', note: 'trước 10/12' })
  expect(t.status).toBe(201)
  expect((await send('PATCH', `/v1/tasks/${t.body.id}`, kManage, { botId, state: 'done' })).body.state).toBe('done')
  const list = await send('GET', `/v1/tasks?botId=${botId}&state=done`, kRun)
  expect(list.body.tasks.map((x: any) => x.title)).toEqual(['Gọi khách ABC'])
  expect((await send('PATCH', `/v1/tasks/${t.body.id}`, kManage, { botId })).status).toBe(400)
})

test('áp đội: dryRun không ghi; lần đầu created; chạy lại skipped; đã có một phần thì 409 team_partial', async () => {
  const pv = await send('POST', '/v1/teams/apply', kManage, { file: TEAM, dryRun: true })
  expect(pv.body.result).toBe('preview')
  expect((await a.bots.list({ spaceId })).some((b) => b.name === 'Hà')).toBe(false)
  const c1 = await send('POST', '/v1/teams/apply', kManage, { file: TEAM })
  expect(c1.body).toMatchObject({ result: 'created' })
  expect(c1.body.bots.map((b: any) => b.name)).toEqual(['Hà', 'Vy'])
  const c2 = await send('POST', '/v1/teams/apply', kManage, { file: TEAM })
  expect(c2.body).toEqual({ result: 'skipped', bots: ['Hà', 'Vy'] })
  const partial = TEAM.replace('  - name: Vy\n', '  - name: Vy\n  - name: Mới\n').replace('## Bot: Vy\n', '## Bot: Vy\n\n## Bot: Mới\n')
  const c3 = await send('POST', '/v1/teams/apply', kManage, { file: partial })
  expect(c3.status).toBe(409); expect(c3.body.error.code).toBe('team_partial'); expect(c3.body.error.message).toContain('Mới')
  expect((await send('POST', '/v1/teams/apply', kRun, { file: TEAM })).status).toBe(403)
})

test('kênh: không có 404; cần mức manage', async () => {
  expect((await send('PATCH', '/v1/channels/khong-co', kManage, { defaultBotId: null })).status).toBe(404)
  expect((await send('PATCH', '/v1/channels/khong-co', kRun, { defaultBotId: null })).status).toBe(403)
})
