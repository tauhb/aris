import { afterAll, beforeAll, expect, test } from 'vitest'
import { signCap, useCap } from '../src/computer.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, botId: string, spaceId: string
beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Khác'))
  const bot = (await a.bots.list({}))[0]
  botId = bot.id; spaceId = bot.spaceId
})
afterAll(async () => { await api?.close() })

test('capability: ký đúng thì nhận một lần; sửa chữ ký hoặc hết hạn thì từ chối', () => {
  const t = signCap('k', { botId: 'b1', kind: 'vnc', mode: 'view', userId: 'u1', exp: Date.now() + 60_000 })
  expect(useCap('k', t)?.botId).toBe('b1')
  expect(useCap('k', t)).toBeNull()
  const t2 = signCap('k', { botId: 'b1', kind: 'vnc', mode: 'view', userId: 'u1', exp: Date.now() + 60_000 })
  expect(useCap('k', `${t2.slice(0, -2)}xx`)).toBeNull()
  expect(useCap('khac', t2)).toBeNull()
  expect(useCap('k', signCap('k', { botId: 'b1', kind: 'vnc', mode: 'view', userId: 'u1', exp: Date.now() - 1 }))).toBeNull()
})

test('chủ bot xem được; điều khiển màn hình cần giữ máy trước; người tổ chức khác không thấy bot', async () => {
  const st = await a.computer.status({ botId })
  expect(st).toMatchObject({ canControl: true, online: false, lease: null, today: { actions: 0 } })
  const v = await a.computer.session({ botId, kind: 'vnc', mode: 'view' })
  expect(v.url).toMatch(/^\/api\/computer\/stream\?cap=/)
  await expect(a.computer.session({ botId, kind: 'vnc', mode: 'control' })).rejects.toMatchObject({ code: 'CONFLICT' })
  await expect(b.computer.status({ botId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(b.computer.take({ botId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('WS luồng máy: thiếu hoặc sai capability bị từ chối', async () => {
  const res = await api.request('/api/computer/stream?cap=sai', { headers: { upgrade: 'websocket' } })
  expect(res.status).not.toBe(101)
})

test('kho bí mật: lưu, liệt kê không có giá trị, tên sai bị từ chối, người ngoài không thấy', async () => {
  await a.secrets.create({ spaceId, name: 'anphat/mat-khau', value: 'Bi-mat#2026' })
  const list = (await a.secrets.list({ spaceId })).items
  expect(list).toEqual([expect.objectContaining({ name: 'anphat/mat-khau', createdByName: 'Minh Anh' })])
  expect(JSON.stringify(list)).not.toContain('Bi-mat')
  await expect(a.secrets.create({ spaceId, name: 'Có Dấu', value: 'x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(b.secrets.list({ spaceId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await a.secrets.delete({ id: list[0].id })
  expect((await a.secrets.list({ spaceId })).items).toEqual([])
})

test('phút dùng máy cộng các đoạn liên tục, bỏ khoảng nghỉ dài', async () => {
  const { busyMinutes } = await import('../src/router.ts')
  const at = (h: number, m: number) => new Date(Date.UTC(2026, 10, 2, h, m))
  expect(busyMinutes([])).toBe(0)
  expect(busyMinutes([at(1, 0), at(1, 5), at(1, 9), at(5, 0), at(5, 4)])).toBe(13)
})

test('máy tính: thành viên thường chỉ xem; confirm sai bị từ chối; owner gọi đúng route runtime', async () => {
  const { runtimeCalls } = await import('./helpers.ts')
  const { schema } = await import('@aris/db')
  const sys = api.deps.systemDb
  const sp = await a.spaces.create({ name: 'Phòng Kế toán' })
  const bot = await a.bots.create({ spaceId: sp.id, name: 'Kiểm Kho' })
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  const cCookie = await api.signUp('c@anphat.vn', 'Bảo')
  const c = rpcClient(api, cCookie)
  const cId = (await c.me.get()).user.id
  const me = await a.me.get()
  await sys.insert(schema.spaceMember).values({ spaceId: sp.id, userId: cId, orgId: me.org.id, role: 'member' })
  const [team] = await sys.insert(schema.computer).values({ orgId: me.org.id, spaceId: sp.id, kind: 'team' }).returning()
  const [priv] = await sys.insert(schema.computer).values({ orgId: me.org.id, spaceId: sp.id, kind: 'private', botId: bot.id }).returning()

  const ov = await c.computer.overview({ spaceId: sp.id })
  expect(ov.canManage).toBe(false)
  await expect(b.computer.overview({ spaceId: sp.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(c.computer.reset({ computerId: team.id, confirm: 'Phòng Kế toán' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.computer.restart({ computerId: team.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.computer.setKind({ botId: bot.id, kind: 'private' })).rejects.toMatchObject({ code: 'FORBIDDEN' })

  await expect(a.computer.reset({ computerId: team.id, confirm: 'Kiểm Kho' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.computer.reset({ computerId: priv.id, confirm: 'Phòng Kế toán' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await a.computer.reset({ computerId: team.id, confirm: 'Phòng Kế toán' })
  await a.computer.reset({ computerId: priv.id, confirm: 'Kiểm Kho' })
  await a.computer.restart({ computerId: team.id })
  await a.computer.setKind({ botId: bot.id, kind: 'private' })
  const calls = runtimeCalls(api)
  expect(calls).toContainEqual(['computer.reset', { computerId: team.id }])
  expect(calls).toContainEqual(['computer.reset', { computerId: priv.id }])
  expect(calls).toContainEqual(['computer.restart', { computerId: team.id }])
  expect(calls).toContainEqual(['computer.set-kind', { botId: bot.id, kind: 'private', userId: me.user.id }])
  expect(calls).toContainEqual(['computer.overview', { spaceId: sp.id }])
})

test('máy ngoài: quyền từng RPC theo chủ máy (device) và owner/admin space (remote)', async () => {
  const { runtimeCalls } = await import('./helpers.ts')
  const { schema } = await import('@aris/db')
  const sys = api.deps.systemDb
  const me = await a.me.get()
  const sp = await a.spaces.create({ name: 'Phòng Kho' })
  const aBot = await a.bots.create({ spaceId: sp.id, name: 'Kho A' })
  await a.members.invite({ email: 'd@anphat.vn', role: 'member' })
  const d = rpcClient(api, await api.signUp('d@anphat.vn', 'Dũng'))
  const dId = (await d.me.get()).user.id
  await sys.insert(schema.spaceMember).values({ spaceId: sp.id, userId: dId, orgId: me.org.id, role: 'member' })
  const [dBot] = await sys.insert(schema.bot).values({ orgId: me.org.id, spaceId: sp.id, ownerId: dId, name: 'Kho D' }).returning()
  const ext = async (target: 'device' | 'remote', name: string) => {
    const [c] = await sys.insert(schema.computer).values({ orgId: me.org.id, spaceId: sp.id, kind: target === 'device' ? 'private' : 'team', target, provider: 'external' }).returning()
    await sys.insert(schema.computerDevice).values({ computerId: c.id, orgId: me.org.id, spaceId: sp.id, ownerUserId: target === 'device' ? me.user.id : null, name, os: 'darwin', arch: 'arm64', hostname: 'h' })
    return c.id
  }
  const mac = await ext('device', 'Mac của Minh Anh'), vps = await ext('remote', 'VPS kho')
  const calls = runtimeCalls(api)

  // Chính sách space: mặc định tắt; chỉ owner/admin đổi; tắt thì kick 4424 mọi máy loại đó.
  expect(await d.computer.spacePolicy.get({ spaceId: sp.id })).toEqual({ allowDevice: false, allowRemote: false, canManage: false })
  await expect(d.computer.spacePolicy.set({ spaceId: sp.id, allowDevice: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(b.computer.spacePolicy.get({ spaceId: sp.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await a.computer.spacePolicy.set({ spaceId: sp.id, allowDevice: true, allowRemote: true })).toEqual({ allowDevice: true, allowRemote: true })

  // Danh sách: thành viên thấy máy nhưng không quản lý; người ngoài không thấy.
  const dv = await d.computer.devices({ spaceId: sp.id })
  expect(dv.devices.map((x) => [x.name, x.canManage])).toEqual([['Mac của Minh Anh', false], ['VPS kho', false]])
  expect((await a.computer.devices({ spaceId: sp.id })).devices.map((x) => [x.name, x.mine, x.canManage])).toEqual([['Mac của Minh Anh', true, true], ['VPS kho', false, true]])
  await expect(b.computer.devices({ spaceId: sp.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })

  for (const id of [mac, vps]) {
    await expect(d.computer.pause({ computerId: id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(d.computer.rename({ computerId: id, name: 'x' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(d.computer.revoke({ computerId: id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(d.computer.rules({ computerId: id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  }
  await a.computer.pause({ computerId: mac })
  expect(calls).toContainEqual(['computer.kick', { computerId: mac, code: 4423 }])
  expect((await a.computer.devices({ spaceId: sp.id })).devices[0].paused).toBe(true)
  await a.computer.resume({ computerId: mac })
  expect((await a.computer.devices({ spaceId: sp.id })).devices[0].paused).toBe(false)
  await a.computer.rename({ computerId: mac, name: 'MacBook' })

  // Gán máy: device chỉ chủ máy, cho bot của mình hoặc bot đã được chia sẻ; remote owner/admin.
  await expect(d.computer.setBotMachine({ botId: dBot.id, computerId: mac, offlineMode: 'wait' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(a.computer.setBotMachine({ botId: dBot.id, computerId: mac, offlineMode: 'wait' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(d.computer.share({ computerId: mac, botId: dBot.id, on: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await a.computer.share({ computerId: mac, botId: dBot.id, on: true })
  await d.computer.setBotMachine({ botId: dBot.id, computerId: mac, offlineMode: 'sandbox' })
  expect(calls).toContainEqual(['computer.set-bot-machine', { botId: dBot.id, computerId: mac, offlineMode: 'sandbox', userId: dId }])
  await a.computer.setBotMachine({ botId: aBot.id, computerId: mac, offlineMode: 'wait' })
  await expect(d.computer.setBotMachine({ botId: dBot.id, computerId: vps, offlineMode: 'wait' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await a.computer.setBotMachine({ botId: dBot.id, computerId: vps, offlineMode: 'fail' })
  // Bỏ gán máy ngoài: chủ bot tự làm được.
  await d.computer.setBotMachine({ botId: dBot.id, computerId: null, offlineMode: 'wait' })
  expect(calls).toContainEqual(['computer.set-bot-machine', { botId: dBot.id, computerId: null, offlineMode: 'wait', userId: dId }])

  // Luật: xem và xoá chỉ người quản lý máy.
  const [rule] = await sys.insert(schema.computerRule).values({ orgId: me.org.id, spaceId: sp.id, computerId: mac, botId: aBot.id, kind: 'command', pattern: 'git status*', createdBy: me.user.id }).returning()
  expect(await a.computer.rules({ computerId: mac })).toEqual([expect.objectContaining({ id: rule.id, kind: 'command', pattern: 'git status*', botId: aBot.id, createdByName: 'Minh Anh' })])
  await expect(d.computer.deleteRule({ ruleId: rule.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await a.computer.deleteRule({ ruleId: rule.id })
  expect(await a.computer.rules({ computerId: mac })).toEqual([])

  // Duyệt lệnh: người không có quyền bị chặn ngay ở API; chủ máy chuyển xuống runtime kèm userId.
  await expect(d.computer.approve({ botId: aBot.id, computerId: mac, cardId: 'c1', decision: 'once' })).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|NOT_FOUND/) })
  await a.computer.approve({ botId: aBot.id, computerId: mac, cardId: 'c1', decision: 'always', scope: 'command', pattern: 'git status*' })
  expect(calls).toContainEqual(['computer.approve', { cardId: 'c1', userId: me.user.id, decision: 'always', scope: 'command', pattern: 'git status*' }])

  // Tắt Mac của thành viên: kick 4424 máy device, VPS không bị đụng.
  const n = calls.length
  await a.computer.spacePolicy.set({ spaceId: sp.id, allowDevice: false })
  expect(calls.slice(n)).toContainEqual(['computer.kick', { computerId: mac, code: 4424 }])
  expect(calls.slice(n)).not.toContainEqual(['computer.kick', { computerId: vps, code: 4424 }])

  // Gỡ máy: kick 4403, máy biến khỏi danh sách, mọi RPC sau đó NOT_FOUND.
  await a.computer.revoke({ computerId: vps })
  expect(calls).toContainEqual(['computer.kick', { computerId: vps, code: 4403 }])
  expect((await a.computer.devices({ spaceId: sp.id })).devices.map((x) => x.id)).toEqual([mac])
  await expect(a.computer.resume({ computerId: vps })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('ảnh máy chỉ lấy từ máy bot đang dùng: đổi sang máy ngoài chưa có ảnh thì không trả ảnh cũ', async () => {
  const { schema, recordComputerEvent } = await import('@aris/db')
  const sys = api.deps.systemDb
  const me = await a.me.get()
  const [sb] = await sys.insert(schema.computer).values({ orgId: me.org.id, spaceId, kind: 'team', target: 'sandbox', provider: 'docker' }).returning()
  const [ex] = await sys.insert(schema.computer).values({ orgId: me.org.id, spaceId, kind: 'team', target: 'device', provider: 'external' }).returning()
  await sys.transaction((tx) => recordComputerEvent(tx, api.deps.env.masterKey, { computerId: sb.id, botId, kind: 'observe', data: {}, frameFileId: 'anh-sandbox' }))
  const rt = api.deps.runtime as unknown as { computer: (op: string, body: unknown) => Promise<unknown> }
  const orig = rt.computer
  let cur = sb.id
  rt.computer = async (op, body) => (op === 'status' ? { computerId: cur, online: true, state: 'running', lease: null, files: [] } : orig(op, body))
  try {
    expect(await a.computer.status({ botId })).toMatchObject({ computerId: sb.id, frameFileId: 'anh-sandbox', frameComputerId: sb.id })
    cur = ex.id
    expect(await a.computer.status({ botId })).toMatchObject({ computerId: ex.id, frameFileId: null, frameComputerId: null })
  } finally { rt.computer = orig }
})

test('Máy tính: bot đã xoá không có trong overview; bot lưu trữ có cờ archived để không vào bảng Bot dùng máy nào', async () => {
  const sp = await a.spaces.create({ name: 'Phòng Xoá' })
  const live = await a.bots.create({ spaceId: sp.id, name: 'Còn Dùng' })
  const arch = await a.bots.create({ spaceId: sp.id, name: 'Lưu Trữ' })
  const gone = await a.bots.create({ spaceId: sp.id, name: 'Đã Xoá' })
  await a.bots.archive({ id: arch.id })
  await a.bots.remove({ id: gone.id, memory: 'delete' })
  const ov = await a.computer.overview({ spaceId: sp.id })
  expect(ov.bots.map((b) => b.id)).not.toContain(gone.id)
  expect(ov.bots.find((b) => b.id === live.id)).toMatchObject({ archived: false })
  expect(ov.bots.find((b) => b.id === arch.id)).toMatchObject({ archived: true })
})
