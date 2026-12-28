import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { parseTeamFile } from '@aris/contracts'
import { schema, seal } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>
let aId: string, orgId: string, spaceId: string
const API_KEY = 'sk-test-KHOA-API-DOI'

const TEAM = `---
format: aris.team
version: 1
name: Đội thử
bots:
  - name: Tín
    models: ["api.deepseek.com/deepseek-chat"]
    playbooks: [doi-soat]
  - name: Lan
groups:
  - name: Nhóm thử
    members: [Tín, Lan]
playbooks:
  - name: doi-soat
routines:
  - bot: Tín
    name: Tin sáng
    schedule: { kind: schedule, every: day, at: "07:00" }
    timezone: Asia/Ho_Chi_Minh
    notify: always
channels:
  - kind: telegram
    name: Khách
    defaultBot: Tín
connections:
  - kind: google_gmail
    bots: [Tín]
---
## Bot: Tín
### Chỉ dẫn
Theo dõi công nợ.
### Routine: Tin sáng
Tóm tắt.

## Bot: Lan

## Playbook: doi-soat
Đối soát.
`
const PICK = { instructions: true, models: true, playbooks: true, routines: true }

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Khác'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  await sys.insert(schema.modelCredential).values({ id: 'cred-tm', orgId, ownerId: aId, label: 'DeepSeek công ty', baseUrl: 'https://api.deepseek.com/v1', apiKey: seal(master, API_KEY, 'model_credential:cred-tm'), models: ['deepseek-chat'] } as never)
})
afterAll(async () => { await api?.close() })

test('importPreview không ghi gì; import tạo bot, nhóm; chế độ Hỏi, lịch tạm dừng, không kết nối', async () => {
  const pv = await a.teams.importPreview({ spaceId, file: TEAM })
  expect(pv.bots.map((x) => x.name)).toEqual(['Tín', 'Lan'])
  expect(pv.bots[0]!.models[0]!.match).not.toBeNull()
  expect(pv.connections[0]!.have).toBe(false)
  expect(await a.bots.list({ spaceId })).toHaveLength(0)
  const r = await a.teams.import({ spaceId, file: TEAM, pick: PICK })
  expect(r.bots.map((x) => x.name)).toEqual(['Tín', 'Lan'])
  expect(r.groups).toHaveLength(1)
  const bots = await a.bots.list({ spaceId })
  expect(bots).toHaveLength(2)
  const rows = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.spaceId, spaceId))
  for (const x of rows) { expect(x.approvalMode).toBe('ask'); expect(x.fleetEnabled).toBe(false) }
  expect(await api.deps.systemDb.select().from(schema.botConnection)).toHaveLength(0)
  const routines = await api.deps.systemDb.select().from(schema.routine).where(eq(schema.routine.spaceId, spaceId))
  expect(routines.every((x) => !x.enabled)).toBe(true)
})

test('tệp sai trả BAD_REQUEST bằng câu tiếng Việt', async () => {
  await expect(a.teams.importPreview({ spaceId, file: '# không có frontmatter' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Tệp đội phải mở đầu bằng khối frontmatter giữa hai dòng ---.' })
  await expect(a.teams.import({ spaceId, file: TEAM.replace('version: 1', 'version: 3'), pick: PICK })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('người ngoài space không xem trước hay nhập được', async () => {
  await expect(b.teams.importPreview({ spaceId, file: TEAM })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(b.teams.import({ spaceId, file: TEAM, pick: PICK })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('exportInfo: bot của người khác mờ kèm lý do; export ra tệp đọc lại được, không có khoá hay id', async () => {
  // Thành viên cùng công ty (b ở công ty khác, dùng cho các test "người ngoài").
  await a.members.invite({ email: 'm@anphat.vn', role: 'member' })
  const m = rpcClient(api, await api.signUp('m@anphat.vn', 'Mai'))
  await a.spaces.addMembers({ spaceId, userIds: [(await m.me.get()).user.id], role: 'member' })
  const bb = await m.bots.create({ spaceId, name: 'Của M' })
  const info = await a.teams.exportInfo({ spaceId })
  expect(info.spaceName).toBe('Kế toán')
  expect(info.bots.find((x) => x.name === 'Tín')!.reason).toBeNull()
  expect(info.bots.find((x) => x.name === 'Tín')!.playbooks).toBe(1)
  // a là chủ space nên là quản trị: xuất được bot của m. m chỉ xuất được bot của mình.
  expect(info.bots.find((x) => x.name === 'Của M')!.reason).toBeNull()
  const infoM = await m.teams.exportInfo({ spaceId })
  expect(infoM.bots.find((x) => x.name === 'Tín')!.reason).toBe('Anh không phải chủ bot hay quản trị space')
  const ids = info.bots.filter((x) => x.name !== 'Của M').map((x) => x.id)
  const out = await a.teams.export({ spaceId, botIds: ids, name: 'Đội thử', description: 'Mô tả' })
  expect(out.fileName).toBe('doi-thu.aris-team.md')
  const parsed = parseTeamFile(out.content)
  expect(parsed.ok).toBe(true)
  for (const s of [API_KEY, 'cred-tm', orgId, aId, spaceId, ...ids]) expect(out.content).not.toContain(s)
  await expect(m.teams.export({ spaceId, botIds: ids, name: 'X', description: '' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(a.teams.export({ spaceId, botIds: [bb.id, 'khong-co'], name: 'X', description: '' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})
