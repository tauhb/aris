import { afterAll, beforeAll, expect, test } from 'vitest'
import { saveSkill, schema } from '@aris/db'
import { and, eq } from 'drizzle-orm'
import { startFakeGithub, type FakeGithub } from '@aris/testkit'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, gh: FakeGithub
beforeAll(async () => {
  gh = await startFakeGithub()
  api = await startTestApi({ runtime: 'real', runtimeTesting: { githubNet: { rawBase: gh.url, ca: gh.ca, ports: [gh.port], lookup: async () => ['127.0.0.1'], isBlocked: (ip) => ip !== '127.0.0.1' } } })
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
}, 120_000)
afterAll(async () => { await api?.close(); await gh?.close() })

test('Cài đặt → Skills qua runtime thật: liệt kê, đọc thân, sửa, gán, bỏ gán, lưu trữ', async () => {
  const [bot] = await a.bots.list({})
  const me = await a.me.get()
  const sk = await api.deps.systemDb.transaction((tx) => saveSkill(tx, api.deps.env.masterKey, { spaceId: bot.spaceId, ownerUserId: me.user.id, name: 'xem-cong-no', description: 'Dùng khi xem công nợ', body: '## Khi nào dùng\nKhi cần.', source: 'taught' }))
  const list = await a.skills.list({})
  expect(list).toEqual([expect.objectContaining({ id: sk.id, name: 'xem-cong-no', source: 'taught', allSpaces: false, spaceIds: [bot.spaceId], bots: [] })])
  expect(list[0].createdAt).toBeInstanceOf(Date)
  await a.skills.update({ id: sk.id, body: '## Khi nào dùng\nKhi cần xem.' })
  expect((await a.skills.get({ id: sk.id })).body).toBe('## Khi nào dùng\nKhi cần xem.')
  await a.skills.assign({ id: sk.id, botId: bot.id })
  expect((await a.skills.list({}))[0].bots).toEqual([bot.id])
  await a.skills.unassign({ id: sk.id, botId: bot.id })
  expect((await a.skills.list({}))[0].bots).toEqual([])
  await a.skills.archive({ id: sk.id })
  expect(await a.skills.list({})).toEqual([])
})

test('skills.create/update phạm vi/forBot qua runtime thật: đủ trường, tên trùng CONFLICT, người khác không đụng được', async () => {
  const [bot] = await a.bots.list({})
  const me = await a.me.get()
  const team = await a.spaces.create({ name: 'Phòng Kho' })
  const teamBot = (await a.bots.create({ spaceId: team.id, name: 'Kho Bot' })).id
  const { id } = await a.skills.create({ name: 'doi-soat-kho', description: 'Dùng khi đối soát kho', body: '# Bước\nMở sổ kho', allSpaces: false, spaceIds: [bot.spaceId], botIds: [bot.id] })
  expect((await a.skills.list({})).find((s) => s.id === id)).toMatchObject({ name: 'doi-soat-kho', description: 'Dùng khi đối soát kho', source: 'manual', allSpaces: false, spaceIds: [bot.spaceId], bots: [bot.id] })
  expect((await a.skills.get({ id })).body).toBe('# Bước\nMở sổ kho')
  await expect(a.skills.create({ name: 'doi-soat-kho', description: '', body: '# x', allSpaces: true, spaceIds: [] })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Bạn đã có skill tên này' })

  // Bot ở space Kho chưa thấy skill; tích thêm space Kho thì thấy.
  expect((await a.skills.forBot({ botId: teamBot })).map((s) => s.name)).not.toContain('doi-soat-kho')
  await a.skills.update({ id, spaceIds: [bot.spaceId, team.id] })
  expect((await a.skills.list({})).find((s) => s.id === id)!.spaceIds.sort()).toEqual([bot.spaceId, team.id].sort())
  expect(await a.skills.forBot({ botId: teamBot })).toContainEqual({ name: 'doi-soat-kho', description: 'Dùng khi đối soát kho', source: 'manual' })

  // Người tổ chức khác: không đọc, không sửa, không tạo vào space của a, không xem danh mục bot của a.
  const b = rpcClient(api, await api.signUp('b@khac.vn', 'Khác'))
  await expect(b.skills.get({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(b.skills.update({ id, allSpaces: true })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(b.skills.create({ name: 'lan-sang', description: '', body: '# x', allSpaces: false, spaceIds: [team.id], botIds: [] })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(b.skills.forBot({ botId: teamBot })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await b.skills.list({})).toEqual([])

  // Thành viên cùng tổ chức nhưng không là chủ skill: FORBIDDEN; nhắn được bot của space thì xem được danh mục.
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  const c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  const cId = (await c.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId: team.id, userId: cId, orgId: me.org.id, role: 'member' })
  await expect(c.skills.get({ id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.skills.update({ id, spaceIds: [] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await c.skills.forBot({ botId: teamBot })).map((s) => s.name)).toContain('doi-soat-kho')
  await expect(c.skills.forBot({ botId: bot.id })).rejects.toMatchObject({ code: 'NOT_FOUND' }) // bot ở space cá nhân của a
  // c không điều khiển được bot của a: không gán vào skill mới của mình được.
  await expect(c.skills.create({ name: 'cua-bao', description: '', body: '# x', allSpaces: false, spaceIds: [team.id], botIds: [teamBot] })).rejects.toMatchObject({ code: 'FORBIDDEN' })

  // Bot chạy bằng CLI: chỉ chủ bot xem danh mục (như threads.send), và danh mục trống vì runner CLI không nạp skill.
  await api.deps.systemDb.update(schema.bot).set({ engine: 'agent' }).where(eq(schema.bot.id, teamBot))
  await expect(c.skills.forBot({ botId: teamBot })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
  expect(await a.skills.forBot({ botId: teamBot })).toEqual([])
  await api.deps.systemDb.update(schema.bot).set({ engine: 'dsh' }).where(eq(schema.bot.id, teamBot))

  // Skill của c ở công ty khác không hiện trong danh sách khi c đang ở công ty của a.
  const bOrgSpace = (await b.spaces.list())[0]!.id
  const other = await api.deps.systemDb.transaction((tx) => saveSkill(tx, api.deps.env.masterKey, { spaceId: bOrgSpace, ownerUserId: cId, name: 'o-cong-ty-khac', description: '', body: '# x', source: 'manual' }))
  expect((await c.skills.list({})).map((s) => s.id)).not.toContain(other.id)

  // 5D: c là quản trị space Kho nhưng không phải chủ bot: không gán skill cá nhân của mình cho bot của a (bot chỉ dùng skill cá nhân của chủ bot).
  await api.deps.systemDb.update(schema.spaceMember).set({ role: 'admin' }).where(and(eq(schema.spaceMember.spaceId, team.id), eq(schema.spaceMember.userId, cId)))
  await expect(c.skills.create({ name: 'cua-bao-kho', description: 'Của Bảo', body: '# x', allSpaces: false, spaceIds: [team.id], botIds: [teamBot] }))
    .rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Chỉ chủ bot gán được skill cá nhân của mình cho bot.' })
  const { id: cs } = await c.skills.create({ name: 'cua-bao-kho', description: 'Của Bảo', body: '# x', allSpaces: false, spaceIds: [team.id] })
  await expect(c.skills.assign({ id: cs, botId: teamBot })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.skills.unassign({ id: cs, botId: teamBot })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await api.deps.systemDb.select().from(schema.skillBot).where(eq(schema.skillBot.skillId, cs))).toEqual([])
})

test('Lấy từ GitHub qua runtime thật: xem trước SKILL.md, lỗi tiếng Việt, lưu ra skill nguồn github có sourceUrl', async () => {
  const [bot] = await a.bots.list({})
  gh.put('/acme/skills/main/doi-chieu/SKILL.md', '---\nname: doi-chieu-ngan-hang\ndescription: Dùng khi đối chiếu sao kê\n---\n# Bước\nTải sao kê.')
  const url = 'https://github.com/acme/skills/tree/main/doi-chieu'
  const pv = await a.skills.githubPreview({ url })
  expect(pv).toEqual({ name: 'doi-chieu-ngan-hang', description: 'Dùng khi đối chiếu sao kê', body: '# Bước\nTải sao kê.', sourceUrl: url, note: 'Chỉ lấy SKILL.md; các tệp khác trong thư mục được bỏ qua.' })
  await expect(a.skills.githubPreview({ url: 'https://gitlab.com/acme/skills/tree/main/x' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Đường dẫn phải là thư mục hoặc tệp SKILL.md trên github.com' })
  await expect(a.skills.githubPreview({ url: 'https://github.com/acme/skills/tree/main/khong-co' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Không tìm thấy SKILL.md ở đường dẫn này' })

  const { id } = await a.skills.create({ name: pv.name, description: pv.description, body: pv.body, allSpaces: false, spaceIds: [bot.spaceId], source: 'github', sourceUrl: pv.sourceUrl })
  expect((await a.skills.list({})).find((s) => s.id === id)).toMatchObject({ name: 'doi-chieu-ngan-hang', source: 'github', sourceUrl: url, spaceIds: [bot.spaceId] })
  expect((await a.skills.get({ id })).body).toBe('# Bước\nTải sao kê.')
  // Lưu dạng chuẩn tính lại ở runtime, không lưu chuỗi người gọi gửi.
  const { id: id2 } = await a.skills.create({ name: 'chuan-hoa', description: '', body: '# x', allSpaces: false, spaceIds: [bot.spaceId], source: 'github', sourceUrl: 'GITHUB.COM/acme/skills/tree/main/x%23y?tab=1#top' })
  expect((await a.skills.list({})).find((s) => s.id === id2)?.sourceUrl).toBe('https://github.com/acme/skills/tree/main/x%23y')
  await expect(a.skills.create({ name: 'khong-url', description: '', body: '# x', allSpaces: true, spaceIds: [], source: 'github' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.skills.create({ name: 'url-la', description: '', body: '# x', allSpaces: true, spaceIds: [], source: 'github', sourceUrl: 'https://evil.vn/x' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Đường dẫn phải là thư mục hoặc tệp SKILL.md trên github.com' })
})

test('skills.undoSave qua runtime thật: bỏ skill bot vừa tạo, khôi phục bản trước lần bot sửa; người khác NOT_FOUND', async () => {
  const [bot] = await a.bots.list({})
  const me = await a.me.get()
  const sys = api.deps.systemDb, key = api.deps.env.masterKey
  // Skill bot vừa tạo (thẻ mang revision 0).
  const made = await sys.transaction((tx) => saveSkill(tx, key, { spaceId: bot.spaceId, ownerUserId: me.user.id, name: 'bot-vua-tao', description: 'd', body: '# mới', source: 'bot' }))
  // Skill viết tay rồi bot sửa: thẻ mang số bản cũ giữ nội dung trước.
  const hand = await sys.transaction((tx) => saveSkill(tx, key, { spaceId: bot.spaceId, ownerUserId: me.user.id, name: 'bot-da-sua', description: 'cũ', body: '# bản tay', source: 'manual' }))
  const edit = await sys.transaction((tx) => saveSkill(tx, key, { id: hand.id, spaceId: bot.spaceId, ownerUserId: me.user.id, name: 'bot-da-sua', description: 'mới', body: '# bản bot', source: 'manual', revisionBy: { botId: bot.id } }))

  // Người khác: cùng tổ chức hay khác tổ chức đều NOT_FOUND.
  const b = rpcClient(api, await api.signUp('undo-b@khac.vn', 'Khác'))
  await expect(b.skills.undoSave({ skillId: made.id, revision: 0 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await a.members.invite({ email: 'undo-c@anphat.vn', role: 'member' })
  const c = rpcClient(api, await api.signUp('undo-c@anphat.vn', 'Cùng tổ chức'))
  await expect(c.skills.undoSave({ skillId: hand.id, revision: edit.revision! })).rejects.toMatchObject({ code: 'NOT_FOUND' })

  expect(await a.skills.undoSave({ skillId: made.id, revision: 0 })).toEqual({ ok: true })
  expect((await a.skills.list({})).map((s) => s.name)).not.toContain('bot-vua-tao')
  await expect(a.skills.undoSave({ skillId: made.id, revision: 0 })).rejects.toMatchObject({ code: 'NOT_FOUND' })

  expect(await a.skills.undoSave({ skillId: hand.id, revision: edit.revision! })).toEqual({ ok: true })
  expect((await a.skills.get({ id: hand.id })).body).toBe('# bản tay')
  expect((await a.skills.list({})).find((s) => s.id === hand.id)).toMatchObject({ description: 'cũ' })
  // Đã đổi sau lần lưu đó: không hoàn tác lần nữa.
  await expect(a.skills.undoSave({ skillId: hand.id, revision: edit.revision! })).rejects.toMatchObject({ code: 'CONFLICT' })
})
