// Gỡ người nghỉ việc khỏi công ty: quyền, chuyển tài sản, từng đường vào bị cắt, chạy lại, cô lập hai công ty, vào lại.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { and, eq } from 'drizzle-orm'
import WebSocket, { WebSocketServer } from 'ws'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appendEvent, createRoutine, insertApiKey, schema } from '@aris/db'
import { attachComputerProxy, closeStreamsOf, signCap } from '../src/computer.ts'
import type { RuntimeClient } from '../src/runtime-client.ts'
import { SIGNUP_TOKEN_HEADER } from '../src/signup.ts'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, lan: Rpc, hoa: Rpc, other: Rpc
let minhId: string, lanId: string, hoaId: string, otherId: string, orgId: string, otherOrg: string
let lanCookie: string
let spaceId: string, botId: string, personalId: string, arisId: string, key: string
let ownRoutine: string, personalRoutine: string, parkedRun: string, liveRun: string, sharedConn: string, deviceId: string, channelId: string

const sys = () => api.deps.systemDb
const daily = { kind: 'schedule', every: 'day', at: '07:00' }
const mkRoutine = async (sp: string, bot: string, createdBy: string) => (await sys().transaction((tx) => createRoutine(tx, api.deps.env.masterKey, {
  spaceId: sp, botId: bot, name: `Lịch ${createdBy}`, instruction: 'Nhắc', trigger: daily, createdBy, userId: null, timezone: 'Asia/Ho_Chi_Minh' }))).id
const routineOn = async (id: string) => (await sys().select().from(schema.routine).where(eq(schema.routine.id, id)))[0]!.enabled
const runOf = async (id: string) => (await sys().select().from(schema.run).where(eq(schema.run.id, id)))[0]!
const v1 = (k: string) => api.request('/v1/bots', { headers: { authorization: `Bearer ${k}` } })
const post = (path: string, cookie: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  api.request(path, { method: 'POST', headers: { cookie, 'content-type': 'application/json', origin: 'http://localhost:3100', ...headers }, body: JSON.stringify(body) })

beforeAll(async () => {
  api = await startTestApi({ env: { ARIS_REAUTH_MS: '3600000' } })
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'admin' })
  lanCookie = await api.signUp('lan@anphat.vn', 'Lan')
  lan = rpcClient(api, lanCookie)
  await minh.members.invite({ email: 'hoa@anphat.vn', role: 'member' })
  hoa = rpcClient(api, await api.signUp('hoa@anphat.vn', 'Hoà'))
  other = rpcClient(api, await api.signUp('chu@khac.vn', 'Chủ khác'))
  ;[minhId, lanId, hoaId, otherId] = await Promise.all([minh, lan, hoa, other].map(async (r) => (await r.me.get()).user.id)) as [string, string, string, string]
  orgId = (await minh.me.get()).org.id
  otherOrg = (await other.me.get()).org.id

  spaceId = (await lan.spaces.create({ name: 'Kho', userIds: [minhId] })).id
  botId = (await lan.bots.create({ spaceId, name: 'Kho nhập' })).id
  const [personal] = await sys().select().from(schema.space).where(and(eq(schema.space.ownerId, lanId), eq(schema.space.isPersonal, true)))
  personalId = personal!.id
  arisId = (await sys().select().from(schema.bot).where(eq(schema.bot.spaceId, personalId)))[0]!.id
  ownRoutine = await mkRoutine(spaceId, botId, `user:${lanId}`)
  personalRoutine = await mkRoutine(personalId, arisId, `bot:${arisId}`)

  const thread = async (sp: string, b: string, userId: string) => (await lan.threads.history({ botId: b })).threadId
  const personalThread = await thread(personalId, arisId, lanId)
  const sharedThread = await thread(spaceId, botId, lanId)
  const run = async (sp: string, b: string, threadId: string, status: string) =>
    (await sys().insert(schema.run).values({ orgId, spaceId: sp, botId: b, threadId, userId: lanId, status, trigger: 'user' }).returning())[0]!.id
  parkedRun = await run(personalId, arisId, personalThread, 'parked')
  liveRun = await run(spaceId, botId, sharedThread, 'running')

  key = (await sys().transaction((tx) => insertApiKey(tx, { orgId, spaceId, userId: lanId, name: 'CI', level: 'read', expiresAt: null }))).key
  await sys().insert(schema.threadShare).values({ orgId, spaceId, threadId: sharedThread, key: 'link-cua-lan', createdBy: lanId, scope: 'all', fromSeq: 0, toSeq: 1 })
  await sys().insert(schema.pushSubscription).values({ orgId, userId: lanId, endpointHash: 'h1', endpointEnc: 'x', keysEnc: 'x' })
  const [cn] = await sys().insert(schema.connector).values({ orgId, kind: 'mcp', label: 'Kho MCP', url: 'https://mcp.test', createdBy: minhId }).returning()
  sharedConn = (await sys().insert(schema.connection).values({ orgId, connectorId: cn!.id, userId: lanId, shared: true, connectionAll: true }).returning())[0]!.id
  await sys().insert(schema.approvalDelegate).values({ orgId, spaceId, fromUserId: minhId, toUserId: lanId })
  const [dept] = await sys().insert(schema.department).values({ orgId, name: 'Kho' }).returning()
  await sys().insert(schema.memberDepartment).values({ orgId, userId: lanId, departmentId: dept!.id })
  await lan.members.invite({ email: 'ban@anphat.vn', role: 'member' })
  channelId = (await sys().insert(schema.channel).values({ orgId, spaceId, ownerId: lanId, kind: 'telegram', name: 'Bot Telegram', defaultBotId: botId, autoReplyStrangers: true, credential: 'x' }).returning())[0]!.id
  await sys().insert(schema.channelMemberLink).values({ channelId, externalUserId: 'tg-lan', userId: lanId, orgId, email: 'lan@anphat.vn' })
  const [comp] = await sys().insert(schema.computer).values({ orgId, spaceId, kind: 'private', target: 'device', provider: 'external', tokenHash: 'th' }).returning()
  deviceId = comp!.id
  await sys().insert(schema.computerDevice).values({ computerId: deviceId, orgId, spaceId, ownerUserId: lanId, name: 'Máy Lan', os: 'darwin', arch: 'arm64', hostname: 'lan' })
}, 120_000)
afterAll(async () => { await api?.close() })

test('quyền: thành viên không gọi được; không gỡ chủ sở hữu, không tự gỡ, không gỡ người công ty khác', async () => {
  await expect(hoa.admin.members.remove({ userId: lanId, receiverId: minhId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(hoa.admin.members.removePreview({ userId: lanId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(lan.admin.members.remove({ userId: minhId })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Không gỡ được chủ sở hữu công ty.' })
  await expect(minh.admin.members.remove({ userId: minhId })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(other.admin.members.remove({ userId: lanId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(other.admin.members.removePreview({ userId: lanId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('đường của better-auth organization đóng hẳn', async () => {
  const [m] = await sys().select().from(schema.member).where(eq(schema.member.userId, hoaId))
  for (const [path, body] of [['remove-member', { memberIdOrEmail: m!.id, organizationId: orgId }], ['leave', { organizationId: orgId }],
    ['update-member-role', { memberId: m!.id, role: 'admin', organizationId: orgId }], ['invite-member', { email: 'a@b.vn', role: 'admin', organizationId: orgId }], ['delete', { organizationId: orgId }]] as const) {
    expect((await post(`/api/auth/organization/${path}`, lanCookie, body)).status).toBe(404)
  }
  expect((await api.request(`/api/auth/organization/list`, { headers: { cookie: lanCookie } })).status).toBe(404)
  expect(await sys().select().from(schema.member).where(eq(schema.member.organizationId, orgId))).toHaveLength(3)
  // Đăng nhập và đọc phiên không bị ảnh hưởng.
  expect((await api.request('/api/auth/get-session', { headers: { cookie: lanCookie } })).status).toBe(200)
})

test('xem trước: bot, space, kênh, kết nối chung; bắt buộc người nhận hợp lệ', async () => {
  const p = await minh.admin.members.removePreview({ userId: lanId })
  expect(p).toMatchObject({ name: 'Lan', needsReceiver: true, sharedConnections: 1, bots: [{ id: botId, name: 'Kho nhập', spaceName: 'Kho' }], spaces: [{ id: spaceId, name: 'Kho' }], channels: [{ id: channelId, name: 'Bot Telegram' }] })
  await expect(minh.admin.members.remove({ userId: lanId })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
  await expect(minh.admin.members.remove({ userId: lanId, receiverId: lanId })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(minh.admin.members.remove({ userId: lanId, receiverId: otherId })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(await routineOn(ownRoutine)).toBe(true)
})

test('gỡ: chuyển tài sản, cắt mọi đường vào, giữ dữ liệu, runtime lỗi không chặn', async () => {
  expect((await v1(key)).status).toBe(200)
  const stream = await lan.threads.subscribe({ botId: arisId, afterSeq: 0 })
  const got: string[] = []
  const ended = (async () => { for await (const x of stream) got.push(String((x.event as { runId?: string }).runId)) })().then(() => 'đóng', () => 'đóng')
  const personalThread = (await lan.threads.history({ botId: arisId })).threadId
  const emit = (runId: string) => sys().transaction((tx) => appendEvent(tx, api.deps.env.masterKey, { threadId: personalThread, event: { type: 'run.cancelled', runId } }))
  await emit('truoc-khi-go')
  await expect.poll(() => got, { timeout: 20_000 }).toContain('truoc-khi-go')

  const cancel = api.deps.runtime.cancel
  api.deps.runtime.cancel = async (...a) => { await cancel(...a); throw new Error('runtime sập') }
  try { await minh.admin.members.remove({ userId: lanId, receiverId: hoaId }) } finally { api.deps.runtime.cancel = cancel }

  // Sự kiện sau lúc gỡ đánh thức luồng: luồng đóng và không nhận nội dung đó.
  await emit('sau-khi-go')
  expect(await Promise.race([ended, new Promise((r) => setTimeout(() => r('còn mở'), 20_000))])).toBe('đóng')
  expect(got).not.toContain('sau-khi-go')

  // Tài sản sang người nhận.
  const [b] = await sys().select().from(schema.bot).where(eq(schema.bot.id, botId))
  expect(b!.ownerId).toBe(hoaId)
  const [sp] = await sys().select().from(schema.space).where(eq(schema.space.id, spaceId))
  expect(sp!.ownerId).toBe(hoaId)
  const members = await sys().select().from(schema.spaceMember).where(eq(schema.spaceMember.spaceId, spaceId))
  expect(members.find((x) => x.userId === hoaId)?.role).toBe('owner')
  expect(members.some((x) => x.userId === lanId)).toBe(false)
  const [ch] = await sys().select().from(schema.channel).where(eq(schema.channel.id, channelId))
  expect(ch!.ownerId).toBe(hoaId)

  // Space Cá nhân giữ nguyên dữ liệu, nhưng không gì tự chạy.
  expect(await sys().select().from(schema.spaceMember).where(eq(schema.spaceMember.spaceId, personalId))).toHaveLength(1)
  expect(await routineOn(personalRoutine)).toBe(false)
  expect(await routineOn(ownRoutine)).toBe(false)
  expect((await runOf(parkedRun)).status).toBe('cancelled')
  expect((await runOf(liveRun)).endReason).not.toBeNull()
  expect(runtimeCalls(api).some((c) => c[0] === 'cancel' && String(c[1]).startsWith(arisId))).toBe(true)

  // Đường vào.
  for (const call of [() => lan.me.get(), () => lan.bots.list({}), () => lan.spaces.list()]) await expect(call()).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  expect((await v1(key)).status).toBe(401)
  expect(await sys().select().from(schema.session).where(eq(schema.session.userId, lanId))).toHaveLength(0)
  expect(await sys().select().from(schema.member).where(eq(schema.member.userId, lanId))).toHaveLength(0)
  expect(await sys().select().from(schema.memberDepartment).where(eq(schema.memberDepartment.userId, lanId))).toHaveLength(0)
  expect(await sys().select().from(schema.pushSubscription).where(eq(schema.pushSubscription.userId, lanId))).toHaveLength(0)
  expect(await sys().select().from(schema.channelMemberLink).where(eq(schema.channelMemberLink.userId, lanId))).toHaveLength(0)
  const [share] = await sys().select().from(schema.threadShare).where(eq(schema.threadShare.createdBy, lanId))
  expect(share!.revokedAt).not.toBeNull()
  const [conn] = await sys().select().from(schema.connection).where(eq(schema.connection.id, sharedConn))
  expect(conn!.disabledAt).not.toBeNull()
  const [deleg] = await sys().select().from(schema.approvalDelegate).where(eq(schema.approvalDelegate.toUserId, lanId))
  expect(deleg!.revokedAt).not.toBeNull()
  const [inv] = await sys().select().from(schema.invitation).where(eq(schema.invitation.email, 'ban@anphat.vn'))
  expect(inv!.status).toBe('canceled')
  const [dev] = await sys().select().from(schema.computerDevice).where(eq(schema.computerDevice.computerId, deviceId))
  expect(dev!.revokedAt).not.toBeNull()
  expect((await sys().select().from(schema.computer).where(eq(schema.computer.id, deviceId)))[0]!.tokenHash).toBeNull()

  // Không xoá người, nhật ký ghi cùng giao dịch.
  expect(await sys().select().from(schema.user).where(eq(schema.user.id, lanId))).toHaveLength(1)
  const actions = (await sys().select().from(schema.auditEvent).where(eq(schema.auditEvent.orgId, orgId))).map((a) => a.action)
  expect(actions).toEqual(expect.arrayContaining(['member.remove', 'bot.transfer']))
  // Công ty khác không bị đụng.
  expect((await other.me.get()).org.id).toBe(otherOrg)
}, 60_000)

test('chạy lại lần hai: NOT_FOUND, không đổi gì', async () => {
  await expect(minh.admin.members.remove({ userId: lanId, receiverId: hoaId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('đăng nhập lại: báo chưa thuộc công ty (không 500); vào lại bằng lời mời mới', async () => {
  const res = await post('/api/auth/sign-in/email', '', { email: 'lan@anphat.vn', password: 'mat-khau-dai-123' })
  expect(res.status).toBe(200)
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const back = rpcClient(api, cookie)
  await expect(back.onboarding.get()).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Tài khoản chưa thuộc tổ chức nào' })
  const { inviteUrl } = await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  expect((await post('/api/signup/rejoin', cookie, {}, { [SIGNUP_TOKEN_HEADER]: inviteUrl.split('#invite=')[1]! })).status).toBe(200)
  expect((await back.me.get()).org.id).toBe(orgId)
  // Quyền cũ không tự sống lại.
  expect((await v1(key)).status).toBe(401)
  expect((await back.spaces.list()).some((s) => s.id === spaceId)).toBe(false)
  expect(await routineOn(personalRoutine)).toBe(false)
})

test('hai quản trị gỡ cùng lúc, người này là người nhận của người kia: không để bot nào có chủ ngoài công ty', async () => {
  const join = async (email: string, name: string) => {
    await minh.members.invite({ email, role: 'member' })
    const c = rpcClient(api, await api.signUp(email, name))
    const id = (await c.me.get()).user.id
    await minh.spaces.addMembers({ spaceId: sp, userIds: [id], role: 'member' })
    await c.bots.create({ spaceId: sp, name: `Bot ${name}` })
    return id
  }
  const sp = (await minh.spaces.create({ name: 'Đua', userIds: [] })).id
  const a = await join('a@anphat.vn', 'A'), b = await join('b@anphat.vn', 'B')
  const got = await Promise.allSettled([minh.admin.members.remove({ userId: a, receiverId: b }), minh.admin.members.remove({ userId: b, receiverId: a })])
  expect(got.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  const inOrg = new Set((await sys().select().from(schema.member).where(eq(schema.member.organizationId, orgId))).map((m) => m.userId))
  const bots = await sys().select().from(schema.bot).where(eq(schema.bot.spaceId, sp))
  expect(bots.every((x) => inOrg.has(x.ownerId))).toBe(true)
})

test('luồng màn hình máy đang mở bị đóng khi gỡ; capability cấp trước đó không dùng được', async () => {
  const up = new WebSocketServer({ port: 0 })
  const server = createServer()
  const runtime = { secret: 'k', streamUrl: () => `ws://127.0.0.1:${(up.address() as AddressInfo).port}` } as unknown as RuntimeClient
  const proxy = attachComputerProxy(server, runtime)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const open = () => new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/computer/stream?cap=${signCap('k', { botId: 'b', kind: 'vnc', mode: 'view', userId: 'u-roi', orgId: 'o', exp: Date.now() + 60_000 })}`)
  const before = open()
  await new Promise((r) => before.once('open', r))
  const stale = signCap('k', { botId: 'b', kind: 'vnc', mode: 'view', userId: 'u-roi', orgId: 'o', exp: Date.now() + 50_000 })
  const closed = new Promise<number>((r) => before.once('close', (c) => r(c)))
  closeStreamsOf('u-roi', 'o')
  expect(await closed).toBe(4403)
  const late = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/computer/stream?cap=${stale}`)
  expect(await new Promise((r) => { late.once('open', () => r('mở')); late.once('error', () => r('từ chối')) })).toBe('từ chối')
  proxy.close(); up.close(); server.close()
})
