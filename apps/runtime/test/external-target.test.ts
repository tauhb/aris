import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, listComputerEvents, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { groupSession, personSession, privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
const ext = 'ext1', token = randomBytes(32).toString('base64url')
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, cfgDir: string, root: string
const kids: ChildProcess[] = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'B1' },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u2', name: 'B2' },
  ])
  await db.insert(schema.spaceComputerPolicy).values({ spaceId: 's1', orgId: 'o1', allowDevice: true })
  await db.insert(schema.computer).values({ id: ext, orgId: 'o1', spaceId: 's1', kind: 'team', target: 'device', provider: 'external', tokenHash: createHash('sha256').update(token).digest('hex') })
  await db.insert(schema.computerDevice).values({ computerId: ext, orgId: 'o1', spaceId: 's1', ownerUserId: 'u1', name: 'Mac thử', os: 'darwin', arch: 'arm64', hostname: 'mac' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  // Bot chỉ chạy lệnh đã được luôn cho phép, không cần người bấm duyệt.
  await db.insert(schema.computerRule).values(['pwd', 'echo lai'].map((pattern) => ({ orgId: 'o1', spaceId: 's1', computerId: ext, botId: 'b1', kind: 'command', pattern, createdBy: 'u1' })))
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-rt-')), gatewayUrl: 'http://127.0.0.1:1', internalSecret: 'x',
    computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin(), offlineWaitMs: 1500 },
  })
  cfgDir = mkdtempSync(join(tmpdir(), 'aris-cfg-'))
  root = realpathSync(mkdtempSync(join(tmpdir(), 'aris-root-')))
  writeFileSync(join(cfgDir, 'hand.json'), JSON.stringify({ url: 'http://x', machineId: ext, token, hubUrl: rt.computerHub.url, target: 'device', root }), { mode: 0o600 })
}, 60_000)
afterAll(async () => { for (const k of kids) k.kill('SIGKILL'); await rt?.close(); await end(); await t?.drop() })

const run = () => { const k = spawn(handBin(), ['run'], { env: { ...process.env, ARIS_CONFIG_DIR: cfgDir }, stdio: 'ignore' }); kids.push(k); return k }
const stopHand = async (k: ChildProcess) => { k.kill('SIGTERM'); await new Promise((r) => k.once('exit', r)); for (let i = 0; i < 50 && rt.computerHub.online(ext); i++) await new Promise((r) => setTimeout(r, 50)) }
const err = async (p: Promise<unknown>) => { try { await p } catch (e) { return e as { code: string; message: string } } throw new Error('không lỗi') }

test('bot gán máy ngoài đang online: lệnh chạy trên máy đó, đúng thư mục', async () => {
  await rt.computers.setBotMachine('b1', ext, 'fail')
  const k = run()
  await rt.computerHub.waitOnline(ext, 20_000)
  expect(rt.computerHub.info(ext)?.root).toBe(root)
  const r = await rt.computers.call<{ stdout: string }>('b1', 'shell.exec', { command: 'pwd' }, 10_000)
  expect(r.stdout.trim()).toBe(root)
  expect(await rt.computers.computerIdOf('b1')).toBe(ext)
  // Reaper không dừng máy ngoài, kể cả khi rảnh rất lâu.
  await rt.reaper.sweep(Date.now() + 365 * 86_400_000)
  expect(rt.computerHub.online(ext)).toBe(true)
  expect(await rt.computers.stopMachine(ext, 'idle', true)).toBe(false)
  await stopHand(k)
}, 60_000)

test('offline + fail: MACHINE_OFFLINE ngay', async () => {
  await rt.computers.setBotMachine('b1', ext, 'fail')
  const t0 = Date.now()
  const e = await err(rt.computers.call('b1', 'shell.exec', { command: 'true' }, 5000))
  expect(e.code).toBe('MACHINE_OFFLINE')
  expect(e.message).toContain('Mac thử')
  expect(Date.now() - t0).toBeLessThan(1000)
})

test('offline + sandbox: chạy trên máy sandbox và ghi sự kiện fallback', async () => {
  await rt.computers.setBotMachine('b1', ext, 'sandbox')
  const id = await rt.computers.forBot('b1')
  expect(id).not.toBe(ext)
  const r = await rt.computers.call<{ stdout: string }>('b1', 'shell.exec', { command: 'echo sb' }, 10_000)
  expect(r.stdout).toBe('sb\n')
  const ev = await db.transaction((tx) => listComputerEvents(tx, master, { botId: 'b1' }))
  expect(ev.some((x) => x.kind === 'fallback')).toBe(true)
}, 60_000)

test('offline + wait: hand nối lại trong lúc chờ thì lệnh chạy', async () => {
  await rt.computers.setBotMachine('b1', ext, 'wait')
  setTimeout(() => run(), 500)
  const r = await rt.computers.call<{ stdout: string }>('b1', 'shell.exec', { command: 'echo lai' }, 10_000)
  expect(r.stdout).toBe('lai\n')
  await stopHand(kids.at(-1)!)
  // Không nối lại: hết offlineWaitMs thì báo lỗi.
  const e = await err(rt.computers.call('b1', 'shell.exec', { command: 'true' }, 5000))
  expect(e.code).toBe('MACHINE_OFFLINE')
}, 60_000)

test('máy đang tạm ngắt: DENIED', async () => {
  await db.update(schema.computerDevice).set({ pausedAt: new Date() }).where(eq(schema.computerDevice.computerId, ext))
  const e = await err(rt.computers.forBot('b1'))
  expect(e).toMatchObject({ code: 'DENIED', message: 'chủ máy đã ngắt máy này' })
  await db.update(schema.computerDevice).set({ pausedAt: null }).where(eq(schema.computerDevice.computerId, ext))
})

test('bot của người khác chưa được chia sẻ: FORBIDDEN; chia sẻ rồi thì được', async () => {
  expect((await err(rt.computers.setBotMachine('b2', ext, 'wait'))).code).toBe('FORBIDDEN')
  await db.update(schema.computerDevice).set({ sharedBotIds: ['b2'] }).where(eq(schema.computerDevice.computerId, ext))
  await rt.computers.setBotMachine('b2', ext, 'fail')
  const [b] = await db.select().from(schema.bot).where(eq(schema.bot.id, 'b2'))
  expect(b).toMatchObject({ computerId: ext, offlineMode: 'fail' })
  await rt.computers.setBotMachine('b2', null, 'wait')
  expect(await rt.computers.computerIdOf('b2')).not.toBe(ext)
})

test('lệnh chưa có luật hiện thẻ duyệt; luật thư mục không theo symlink ra chỗ khác', async () => {
  await rt.computers.setBotMachine('b1', ext, 'fail')
  mkdirSync(join(root, 'ok')); mkdirSync(join(root, 'kin')); symlinkSync(join(root, 'kin'), join(root, 'ok', 'lien'))
  await db.insert(schema.computerRule).values({ orgId: 'o1', spaceId: 's1', computerId: ext, botId: 'b1', kind: 'write', pattern: join(root, 'ok'), createdBy: 'u1' })
  const k = run()
  await rt.computerHub.waitOnline(ext, 20_000)
  await rt.computers.call('b1', 'fs.write', { path: 'ok/a.txt', content: 'x', encoding: 'utf8' }, 10_000)
  const post = vi.spyOn(rt.projector, 'postCard')
  const p = rt.computers.call<{ stdout: string }>('b1', 'shell.exec', { command: 'echo duyet' }, 10_000)
  for (let i = 0; i < 200 && !post.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 10))
  await post.mock.results[0].value
  const card = post.mock.calls[0][2] as { id: string; ask: unknown }
  expect(card.ask).toMatchObject({ kind: 'command', command: 'echo duyet', cwd: root })
  await rt.approvals.answer({ cardId: card.id, userId: 'u1', decision: 'once' })
  expect((await p).stdout).toBe('duyet\n')
  // Ghi qua symlink trong thư mục đã cho phép ra thư mục khác: phải hỏi.
  const w = rt.computers.call('b1', 'fs.write', { path: 'ok/lien/b.txt', content: 'x', encoding: 'utf8' }, 10_000)
  for (let i = 0; i < 200 && post.mock.calls.length < 2; i++) await new Promise((r) => setTimeout(r, 10))
  await post.mock.results[1].value
  const c2 = post.mock.calls[1][2] as { id: string; ask: unknown }
  expect(c2.ask).toEqual({ kind: 'write', path: join(root, 'kin', 'b.txt') })
  await rt.approvals.answer({ cardId: c2.id, userId: 'u1', decision: 'deny' })
  await expect(w).rejects.toMatchObject({ code: 'DENIED' })
  post.mockRestore()
  await stopHand(k)
}, 60_000)

test('lệnh máy ngoài mang khoá phiên tới thẻ duyệt; Dừng phiên khác của cùng bot không huỷ thẻ này', async () => {
  await rt.computers.setBotMachine('b1', ext, 'fail')
  const k = run()
  await rt.computerHub.waitOnline(ext, 20_000)
  const grp = groupSession('b1', 'th-nhom')
  // Thread nhóm của test không có thật: thay phần ghi DB, chỉ xem thẻ được đăng cho khoá nào.
  const post = vi.spyOn(rt.projector, 'postCard').mockResolvedValue('m-gia')
  const upd = vi.spyOn(rt.projector, 'updateCard').mockResolvedValue(undefined)
  try {
    const p = rt.computers.call('b1', 'shell.exec', { command: 'echo phien' }, 10_000, { session: grp })
    for (let i = 0; i < 200 && !post.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 10))
    expect(post.mock.calls[0][0]).toBe(grp)
    rt.approvals.cancelBot(privateSession('b1'))
    await new Promise((r) => setTimeout(r, 100))
    expect(upd).not.toHaveBeenCalled()
    rt.approvals.cancelBot(grp)
    await expect(p).rejects.toMatchObject({ code: 'DENIED' })
  } finally { post.mockRestore(); upd.mockRestore(); await stopHand(k) }
}, 60_000)

test('trang sang site lạ sau browser.act: thẻ duyệt site đăng theo khoá phiên gọi', async () => {
  await rt.computers.setBotMachine('b1', ext, 'fail')
  const k = run()
  await rt.computerHub.waitOnline(ext, 20_000)
  const grp = groupSession('b1', 'th-nhom')
  const real = rt.computerHub.call.bind(rt.computerHub) as (...a: unknown[]) => Promise<unknown>
  // Hand thật không có trình duyệt: giả lệnh màn hình và trang đích, còn lại đi hub thật.
  const hubCall = vi.spyOn(rt.computerHub, 'call').mockImplementation(((id: string, method: string, ...rest: unknown[]) => {
    if (method === 'screen.list') return Promise.resolve({ screens: [{ botId: 'b1', display: 1, lastActiveMs: 0 }] })
    if (method === 'browser.act') return Promise.resolve({ url: 'https://la.vn', title: '' })
    if (method === 'browser.navigate') return Promise.resolve({})
    return real(id, method, ...rest)
  }) as never)
  const post = vi.spyOn(rt.projector, 'postCard').mockResolvedValue('m-gia')
  const upd = vi.spyOn(rt.projector, 'updateCard').mockResolvedValue(undefined)
  try {
    const p = rt.computers.call('b1', 'browser.act', { ref: 'e1', action: 'click' }, 10_000, { session: grp })
    for (let i = 0; i < 200 && !post.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 10))
    expect(post.mock.calls[0][0]).toBe(grp)
    expect((post.mock.calls[0][2] as { ask: unknown }).ask).toEqual({ kind: 'site', origin: 'https://la.vn' })
    rt.approvals.cancelBot(grp)
    await expect(p).rejects.toMatchObject({ code: 'DENIED' })
  } finally { hubCall.mockRestore(); post.mockRestore(); upd.mockRestore(); await stopHand(k) }
}, 60_000)

test('offline + sandbox: cửa duyệt theo máy thực sự dùng (sandbox) nên vẫn hỏi; lời gọi đã duyệt cho máy ngoài thì không chạy trên sandbox', async () => {
  await rt.computers.setBotMachine('b1', ext, 'sandbox')
  expect(rt.computerHub.online(ext)).toBe(false)
  const post = vi.spyOn(rt.projector, 'postCard')
  try {
    const v = rt.gate.check({ botId: 'b1', toolCallId: 'fb1', tool: 'shell', args: { command: 'echo fb' } })
    for (let i = 0; i < 200 && !post.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 10))
    const card = post.mock.calls[0]?.[2] as { id: string; kind: string } | undefined
    expect(card?.kind).toBe('tool-approval')
    await post.mock.results[0].value
    await rt.gate.answer({ cardId: card!.id, userId: 'u1', decision: 'deny' })
    expect(await v).toMatchObject({ verdict: 'deny' })
  } finally { post.mockRestore() }
  const e = await err(rt.computers.call('b1', 'shell.exec', { command: 'echo fb' }, 5000, { external: true }))
  expect(e.code).toBe('DENIED')
}, 60_000)

test('máy ngoài online: cửa duyệt nhường 2E và đánh dấu lời gọi là của máy ngoài', async () => {
  await rt.computers.setBotMachine('b1', ext, 'sandbox')
  const k = run()
  await rt.computerHub.waitOnline(ext, 20_000)
  expect(await rt.gate.check({ botId: 'b1', toolCallId: 'on1', tool: 'shell', args: { command: 'pwd' } })).toEqual({ verdict: 'allow', external: true })
  const r = await rt.computers.call<{ stdout: string }>('b1', 'shell.exec', { command: 'pwd' }, 10_000, { external: true })
  expect(r.stdout.trim()).toBe(root)
  await stopHand(k)
}, 60_000)

test('trò chuyện mật: máy ngoài bị từ chối trước mọi lệnh, kể cả hỏi đường dẫn; không thẻ duyệt, không nhật ký', async () => {
  await db.insert(schema.thread).values({ id: 'tsealed', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'sealed' })
  await rt.computers.setBotMachine('b1', ext, 'fail')
  const k = run()
  await rt.computerHub.waitOnline(ext, 20_000)
  const sent = vi.spyOn(rt.computerHub, 'call')
  const before = (await db.select().from(schema.computerEvent)).length
  const session = personSession('b1', 'tsealed')
  for (const [method, internal] of [['fs.list', false], ['fs.read', false], ['fs.resolve', true]] as const) {
    const e = await err(rt.computers.call('b1', method, { path: 'NOI-DUNG-MAT' }, 5000, { session, internal }))
    expect(e.code, method).toBe('DENIED')
  }
  // agent.detect là lệnh runtime tự hỏi khi máy vừa nối.
  const files = () => sent.mock.calls.map((c) => c[1]).filter((m) => m.startsWith('fs.'))
  expect(files()).toEqual([])
  expect((await db.select().from(schema.computerEvent)).length).toBe(before)
  // Phiên thường vẫn dùng máy ngoài như cũ.
  await rt.computers.call('b1', 'fs.resolve', { path: 'a.txt' }, 5000, { internal: true })
  expect(files()).toEqual(['fs.resolve'])
  sent.mockRestore()
  await stopHand(k)
}, 60_000)

test('ghim máy: máy của bot khác với máy đã ghim thì lệnh không chạy', async () => {
  await rt.computers.setBotMachine('b1', ext, 'sandbox')
  await expect(rt.computers.call('b1', 'shell.exec', { command: 'true' }, 5000, { computerId: ext })).rejects.toMatchObject({ code: 'DENIED' })
}, 60_000)
