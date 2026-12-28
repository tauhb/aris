import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { HandError } from '../src/computers/hub.ts'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, listComputerEvents, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { Approvals, askOf, matches, type Ask } from '../src/computers/approvals.ts'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { groupSession, privateSession } from '../src/session-key.ts'
import { CANCELLED, EXTERNAL_DENIED } from '../src/approvals/texts.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime
const cmd = (command: string): Ask => ({ kind: 'command', command, cwd: '/' })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values(['u1', 'u2', 'u3'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'u3', orgId: 'o1', role: 'admin' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'B1' })
  await db.insert(schema.computer).values([
    { id: 'dev', orgId: 'o1', spaceId: 's1', target: 'device', provider: 'external' },
    { id: 'vps', orgId: 'o1', spaceId: 's1', target: 'remote', provider: 'external' },
  ])
  await db.insert(schema.computerDevice).values([
    { computerId: 'dev', orgId: 'o1', spaceId: 's1', ownerUserId: 'u1', name: 'Mac', os: 'darwin', arch: 'arm64', hostname: 'm' },
    { computerId: 'vps', orgId: 'o1', spaceId: 's1', ownerUserId: null, name: 'VPS', os: 'linux', arch: 'amd64', hostname: 'v' },
  ])
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-rt-')), gatewayUrl: 'http://127.0.0.1:1', internalSecret: 'x',
    computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() },
  })
})
afterAll(async () => { await rt?.close(); await end(); await t?.drop() })

describe('matches', () => {
  test('luôn cho phép theo mẫu "git status*" không khớp "git status; rm -rf ~"', () => expect(matches({ kind: 'command', pattern: 'git status*' }, cmd('git status; rm -rf ~'))).toBe(false))
  test('mẫu * không khớp mọi kiểu nối lệnh, thay lệnh, chuyển hướng', () => {
    for (const c of ['git status && rm -rf ~', 'git status || x', 'git status | sh', 'git status `rm x`', 'git status $(rm x)', 'git status\nrm x', 'git status > ~/.zshrc', 'git status < /etc/passwd', 'git status & rm x']) {
      expect(matches({ kind: 'command', pattern: 'git status*' }, cmd(c)), c).toBe(false)
    }
  })
  test('mẫu * khớp theo từ; chính xác thì so sau khi gộp khoảng trắng', () => {
    expect(matches({ kind: 'command', pattern: 'git status*' }, cmd('git status --short'))).toBe(true)
    expect(matches({ kind: 'command', pattern: 'git status*' }, cmd('  git   status '))).toBe(true)
    expect(matches({ kind: 'command', pattern: 'git status*' }, cmd('git statusx'))).toBe(false)
    expect(matches({ kind: 'command', pattern: '*' }, cmd('ls'))).toBe(false)
    expect(matches({ kind: 'command', pattern: 'npm test' }, cmd('npm  test'))).toBe(true)
    expect(matches({ kind: 'command', pattern: 'npm test' }, cmd('npm test -- x'))).toBe(false)
    expect(matches({ kind: 'command', pattern: 'a; b' }, cmd('a;  b'))).toBe(false)
  })
  test('dir /a/b không khớp /a/bc', () => expect(matches({ kind: 'write', pattern: '/a/b' }, { kind: 'write', path: '/a/bc/x' })).toBe(false))
  test('luật đọc thư mục (dir) không cho ghi; luật ghi (write) cho cả ghi và đọc', () => {
    expect(matches({ kind: 'dir', pattern: '/a/b' }, { kind: 'write', path: '/a/b/x' })).toBe(false)
    expect(matches({ kind: 'dir', pattern: '/a/b' }, { kind: 'read', path: '/a/b/x' })).toBe(true)
    expect(matches({ kind: 'write', pattern: '/a/b' }, { kind: 'write', path: '/a/b/x' })).toBe(true)
    expect(matches({ kind: 'write', pattern: '/a/b' }, { kind: 'read', path: '/a/b/x' })).toBe(true)
  })
  test('dir chỉ khớp chính nó và thư mục con, đã chuẩn hoá', () => {
    expect(matches({ kind: 'dir', pattern: '/a/b' }, { kind: 'read', path: '/a/b' })).toBe(true)
    expect(matches({ kind: 'write', pattern: '/a/b/' }, { kind: 'write', path: '/a/b/c/d' })).toBe(true)
    expect(matches({ kind: 'write', pattern: '/a/b' }, { kind: 'write', path: '/a/b/../c' })).toBe(false)
    expect(matches({ kind: 'write', pattern: 'a/b' }, { kind: 'write', path: '/x/a/b' })).toBe(false)
  })
  test('site so origin chính xác', () => {
    expect(matches({ kind: 'site', pattern: 'https://anphat.vn' }, { kind: 'site', origin: 'https://anphat.vn' })).toBe(true)
    for (const o of ['http://anphat.vn', 'https://anphat.vn:8443', 'https://x.anphat.vn', 'https://anphat.vn.evil.com']) expect(matches({ kind: 'site', pattern: 'https://anphat.vn' }, { kind: 'site', origin: o }), o).toBe(false)
  })
  test('askOf: chuẩn hoá đường theo root, xem màn không hỏi', () => {
    expect(askOf('fs.write', { path: '../x' }, '/r/home')).toEqual({ kind: 'write', path: '/r/x' })
  // Mảnh ghi hỏi như một lần ghi: thẻ chỉ có đường dẫn, không có nội dung.
  expect(askOf('fs.writeChunk', { path: '../x', content: 'YmktbWF0', offset: 0, total: 3 }, '/r/home')).toEqual({ kind: 'write', path: '/r/x' })
    expect(askOf('browser.navigate', { url: 'https://a.vn/x?y' }, '/r')).toEqual({ kind: 'site', origin: 'https://a.vn' })
    expect(askOf('screen.capture', {}, '/r')).toBeNull()
    expect(askOf('browser.snapshot', {}, '/r')).toBeNull()
    expect(askOf('screen.launch', { app: 'x' }, '/r')?.kind).toBe('command')
  })
})

function fake() {
  const cards: Array<Record<string, unknown>> = []
  const projector = { postCard: vi.fn(async (_b: string, _r: string | undefined, c: Record<string, unknown>) => { cards.push(c); return `m${cards.length}` }), updateCard: vi.fn(async (_m: string, c: Record<string, unknown>) => { cards.push(c) }) }
  return { cards, projector }
}
const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 10)) }

test('askOf: liệt kê tên trong root không hỏi; đọc nội dung và ngoài root vẫn hỏi', () => {
  expect(askOf('fs.list', {}, '/r')).toBeNull()
  expect(askOf('fs.list', { path: 'a/b', depth: 2 }, '/r')).toBeNull()
  expect(askOf('fs.list', { path: '/r/a' }, '/r')).toBeNull()
  expect(askOf('fs.list', { path: '../x' }, '/r')).toEqual({ kind: 'read', path: '/x' })
  expect(askOf('fs.list', { path: '/rr' }, '/r')).toEqual({ kind: 'read', path: '/rr' })
  expect(askOf('fs.read', { path: 'a.txt' }, '/r')).toEqual({ kind: 'read', path: '/r/a.txt' })
  expect(askOf('fs.search', { pattern: 'x' }, '/r')).toEqual({ kind: 'read', path: '/r' })
})

test('máy từ chối đường dẫn (chính sách, ngoài root) thì trả lỗi ngay, không hiện thẻ', async () => {
  const { cards, projector } = fake()
  for (const code of ['DENIED', 'PATH_OUTSIDE_ROOT']) {
    const ap = new Approvals({ db, master, projector, resolve: async () => { throw new HandError(code, 'x') } })
    await expect(ap.check({ computerId: 'dev', botId: 'b1', method: 'fs.list', params: { path: '/Users/a/.ssh' }, root: '/r' })).rejects.toMatchObject({ code })
  }
  expect(cards).toEqual([])
})

test('lệnh chưa có luật thì hiện thẻ và chờ; cho phép một lần thì chạy, lần sau vẫn hỏi', async () => {
  const { cards, projector } = fake()
  const ap = new Approvals({ db, master, projector })
  const p = ap.check({ computerId: 'dev', botId: 'b1', method: 'shell.exec', params: { command: 'ls' }, root: '/r' })
  await until(() => cards.length > 0)
  expect(cards[0]).toMatchObject({ kind: 'approval', botId: 'b1', computerName: 'Mac', ask: { kind: 'command', command: 'ls' }, state: 'waiting' })
  await ap.answer({ cardId: cards[0].id as string, userId: 'u1', decision: 'once' })
  await p
  expect(cards.at(-1)).toMatchObject({ state: 'allowed', decidedBy: 'u1' })
  const p2 = ap.check({ computerId: 'dev', botId: 'b1', method: 'shell.exec', params: { command: 'ls' }, root: '/r' })
  await until(() => cards.length > 2)
  expect(cards[2]).toMatchObject({ state: 'waiting' })
  await ap.answer({ cardId: cards[2].id as string, userId: 'u1', decision: 'deny' })
  await expect(p2).rejects.toMatchObject({ code: 'DENIED' })
  const ev = await db.transaction((tx) => listComputerEvents(tx, master, { botId: 'b1' }))
  expect(ev.filter((e) => e.kind === 'approval').map((e) => (e.data as { decision: string }).decision)).toEqual(['once', 'deny'])
})

test('luôn cho phép theo mẫu tạo luật; lần sau không hỏi, lệnh nối vẫn hỏi', async () => {
  const { cards, projector } = fake()
  const ap = new Approvals({ db, master, projector, timeoutMs: 300 })
  const p = ap.check({ computerId: 'dev', botId: 'b1', method: 'shell.exec', params: { command: 'git status' }, root: '/r' })
  await until(() => cards.length > 0)
  await expect(ap.answer({ cardId: cards[0].id as string, userId: 'u1', decision: 'always', pattern: 'rm*' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await ap.answer({ cardId: cards[0].id as string, userId: 'u1', decision: 'always', scope: 'command', pattern: 'git status*' })
  await p
  await ap.check({ computerId: 'dev', botId: 'b1', method: 'shell.exec', params: { command: 'git status -s' }, root: '/r' })
  expect(cards).toHaveLength(2)
  await expect(ap.check({ computerId: 'dev', botId: 'b1', method: 'shell.exec', params: { command: 'git status; rm -rf ~' }, root: '/r' })).rejects.toMatchObject({ code: 'DENIED' })
  expect(cards).toHaveLength(4)
})

test('lưới chặn: lệnh nguy hiểm vẫn hỏi dù máy có luật cho phép, thẻ mang nhãn và không có Luôn cho phép; lệnh sạch đi như cũ', async () => {
  const { cards, projector } = fake()
  const ap = new Approvals({ db, master, projector })
  await db.insert(schema.computerRule).values([
    { orgId: 'o1', spaceId: 's1', computerId: 'dev', botId: 'b1', kind: 'command', pattern: 'rm -rf /etc', createdBy: 'u1' },
    { orgId: 'o1', spaceId: 's1', computerId: 'dev', botId: 'b1', kind: 'command', pattern: 'make build*', createdBy: 'u1' },
  ])
  await ap.check({ computerId: 'dev', botId: 'b1', method: 'shell.exec', params: { command: 'make build all' }, root: '/r' })
  expect(cards).toHaveLength(0)
  const p = ap.check({ computerId: 'dev', botId: 'b1', method: 'shell.exec', params: { command: 'rm -rf /etc' }, root: '/r' })
  await until(() => cards.length > 0)
  expect(cards[0]).toMatchObject({ kind: 'approval', noAlways: true, guard: 'danger', reason: 'Lệnh nguy hiểm · Xoá thư mục hệ thống', ask: { command: 'rm -rf /etc' } })
  await expect(ap.answer({ cardId: cards[0].id as string, userId: 'u1', decision: 'always', scope: 'command', pattern: 'rm -rf /etc' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await ap.answer({ cardId: cards[0].id as string, userId: 'u1', decision: 'once' })
  await p
  // Lệnh tool lạ ghi dạng lệnh không qua lưới.
  expect(askOf('screen.launch', { app: 'rm -rf /' }, '/r')).not.toHaveProperty('shell')
})

test('lưới chặn: thẻ của CLI mang nhãn lưới; lệnh không đọc hết hiện vàng', async () => {
  const { cards, projector } = fake()
  const ap = new Approvals({ db, master, projector })
  const p = ap.ask({ computerId: 'dev', botId: 'b1', ask: { kind: 'command', command: 'rm -rf "$BUILD_DIR"/', cwd: '/r', shell: true }, agent: { name: 'Claude Code', plan: 'Claude' } })
  await until(() => cards.length > 0)
  expect(cards[0]).toMatchObject({ noAlways: true, guard: 'unreadable', reason: 'Không đọc hết lệnh · cần bạn xem' })
  await ap.answer({ cardId: cards[0].id as string, userId: 'u1', decision: 'deny' })
  await expect(p).resolves.toBe('denied')
  const q = ap.ask({ computerId: 'dev', botId: 'b1', ask: { kind: 'command', command: 'ls -la', cwd: '/r', shell: true }, agent: { name: 'Claude Code', plan: 'Claude' } })
  await until(() => cards.length > 2)
  expect(cards[2]).not.toHaveProperty('guard')
  await ap.answer({ cardId: cards[2].id as string, userId: 'u1', decision: 'once' })
  await expect(q).resolves.toBe('allowed')
})

test('không ai bấm thì hết giờ → DENIED và thẻ chuyển "timeout"', async () => {
  const { cards, projector } = fake()
  const ap = new Approvals({ db, master, projector, timeoutMs: 200 })
  await expect(ap.check({ computerId: 'dev', botId: 'b1', method: 'browser.navigate', params: { url: 'https://moi.vn' }, root: '/r' })).rejects.toMatchObject({ code: 'DENIED' })
  expect(cards.at(-1)).toMatchObject({ state: 'timeout' })
})

test('Approvals.expire(messageId): lệnh bị từ chối vì hết giờ, thẻ chuyển timeout', async () => {
  const { cards, projector } = fake()
  const ap = new Approvals({ db, master, projector: { ...projector, postCard: async (...a: Parameters<typeof projector.postCard>) => { await projector.postCard(...a); return 'msg-may' } } })
  const q = ap.check({ computerId: 'dev', botId: 'b1', method: 'browser.navigate', params: { url: 'https://moi.vn' }, root: '/r' })
  await until(() => cards.length > 0)
  expect(ap.expire('msg-khac')).toBe(false)
  expect(ap.expire('msg-may')).toBe(true)
  await expect(q).rejects.toMatchObject({ code: 'DENIED' })
  expect(cards.at(-1)).toMatchObject({ state: 'timeout' })
})

test('người không có quyền bấm duyệt bị từ chối', async () => {
  const { cards, projector } = fake()
  const ap = new Approvals({ db, master, projector, timeoutMs: 2000 })
  const p = ap.check({ computerId: 'dev', botId: 'b1', method: 'fs.write', params: { path: 'a.txt' }, root: '/r' })
  await until(() => cards.length > 0)
  // Máy device: chỉ chủ máy; admin space cũng không được.
  for (const u of ['u2', 'u3']) await expect(ap.answer({ cardId: cards[0].id as string, userId: u, decision: 'once' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await ap.answer({ cardId: cards[0].id as string, userId: 'u1', decision: 'once' })
  await p
  // Máy remote: owner/admin space được, member không.
  const q = ap.check({ computerId: 'vps', botId: 'b1', method: 'fs.write', params: { path: 'a.txt' }, root: '/r' })
  await until(() => cards.length > 2)
  await expect(ap.answer({ cardId: cards[2].id as string, userId: 'u2', decision: 'once' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await ap.answer({ cardId: cards[2].id as string, userId: 'u3', decision: 'once' })
  await q
})

test('máy sandbox không đi qua bộ duyệt', async () => {
  const spy = vi.spyOn(rt.approvals, 'check')
  const r = await rt.computers.call<{ stdout: string }>('b1', 'shell.exec', { command: 'echo sb' }, 10_000)
  expect(r.stdout).toBe('sb\n')
  expect(spy).not.toHaveBeenCalled()
}, 60_000)

test('liệt kê thư mục trong root không hiện thẻ, kể cả khi đường viết khác root nhưng máy giải ra trong root', async () => {
  const { cards, projector } = fake()
  const ap = new Approvals({ db, master, projector, resolve: async (_c, p) => p.replace(/^\/var\//, '/private/var/') })
  await ap.check({ computerId: 'dev', botId: 'b1', method: 'fs.list', params: { path: 'src' }, root: '/private/var/r' })
  await ap.check({ computerId: 'dev', botId: 'b1', method: 'fs.list', params: { path: '/var/r/src' }, root: '/private/var/r' })
  expect(cards).toEqual([])
  const p = ap.check({ computerId: 'dev', botId: 'b1', method: 'fs.read', params: { path: 'src/a.ts' }, root: '/private/var/r' })
  await until(() => cards.length > 0)
  expect(cards[0]).toMatchObject({ ask: { kind: 'read', path: '/private/var/r/src/a.ts' }, state: 'waiting' })
  await ap.answer({ cardId: cards[0].id as string, userId: 'u1', decision: 'deny' })
  await expect(p).rejects.toMatchObject({ code: 'DENIED' })
})

describe('huỷ trong lúc đang đăng thẻ', () => {
  const ask = { computerId: 'dev', botId: 'b1', method: 'shell.exec', params: { command: 'echo x' }, root: '/tmp' }

  test('cancelBot khi postCard chưa xong vẫn huỷ ngay, không đợi hết giờ', async () => {
    let posted!: () => void, release!: () => void
    const started = new Promise<void>((r) => { posted = r }), gate = new Promise<void>((r) => { release = r })
    const a = new Approvals({ db, master, timeoutMs: 2_000, projector: { postCard: async () => { posted(); await gate; return 'm1' }, updateCard: async () => {} } })
    const out = a.check(ask).then(() => 'qua', (e: Error) => e.message)
    await started
    a.cancelBot(privateSession('b1'))
    release()
    expect(await out).not.toMatch(/không ai duyệt|^qua$/)
  })

  test('postCard lỗi: báo lỗi và không để lại thẻ chờ', async () => {
    const a = new Approvals({ db, master, projector: { postCard: async () => { throw new Error('hỏng') }, updateCard: async () => {} } })
    await expect(a.check(ask)).rejects.toThrow('hỏng')
    expect((a as unknown as { waiting: Map<string, unknown> }).waiting.size).toBe(0)
  })
})

test('thẻ của Codex: trả kết quả thay vì ném lỗi, không nhận Luôn cho phép, không dùng luật đã có', async () => {
  const { cards, projector } = fake()
  const ap = new Approvals({ db, master, projector })
  await db.insert(schema.computerRule).values({ orgId: 'o1', spaceId: 's1', computerId: 'dev', botId: 'b1', kind: 'command', pattern: 'ls-codex', createdBy: 'u1' })
  const p = ap.ask({ computerId: 'dev', botId: 'b1', ask: { kind: 'command', command: 'ls-codex', cwd: '/r' }, agent: { name: 'Codex', plan: 'ChatGPT' } })
  await until(() => cards.length > 0)
  expect(cards[0]).toMatchObject({ kind: 'approval', noAlways: true, ask: { command: 'ls-codex' } })
  await expect(ap.answer({ cardId: cards[0].id as string, userId: 'u1', decision: 'always' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await expect(ap.answer({ cardId: cards[0].id as string, userId: 'u2', decision: 'once' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await ap.answer({ cardId: cards[0].id as string, userId: 'u1', decision: 'deny' })
  await expect(p).resolves.toBe('denied')
})

test('thẻ của Codex: Dừng thì trả cancelled, cho phép thì allowed', async () => {
  const { cards, projector } = fake()
  const ap = new Approvals({ db, master, projector })
  const a = ap.ask({ computerId: 'dev', botId: 'b1', ask: { kind: 'write', path: '/r/a.md' }, agent: { name: 'Codex', plan: 'ChatGPT' } })
  await until(() => cards.length > 0)
  ap.cancelBot(privateSession('b1'), 'stopped')
  await expect(a).resolves.toBe('cancelled')
  const before = cards.length
  const b = ap.ask({ computerId: 'dev', botId: 'b1', ask: { kind: 'write', path: '/r/b.md' }, agent: { name: 'Codex', plan: 'ChatGPT' } })
  await until(() => cards.length > before)
  await ap.answer({ cardId: cards[cards.length - 1].id as string, userId: 'u1', decision: 'once' })
  await expect(b).resolves.toBe('allowed')
})

describe('thẻ theo phiên', () => {
  const ask = (command: string) => ({ computerId: 'dev', botId: 'b1', method: 'shell.exec', params: { command }, root: '/r' })
  const outcome = (p: Promise<void>) => p.then(() => 'qua', (e: Error) => e.message)

  test('thẻ đăng theo khoá phiên gọi lệnh; thiếu session thì theo phiên riêng của bot', async () => {
    const { cards, projector } = fake()
    const ap = new Approvals({ db, master, projector, timeoutMs: 200 })
    await outcome(ap.check({ ...ask('echo a'), session: groupSession('b1', 'th-nhom') }))
    await outcome(ap.check(ask('echo b')))
    expect(projector.postCard.mock.calls.map((c) => c[0])).toEqual([groupSession('b1', 'th-nhom'), 'b1'])
    expect(cards.filter((c) => c.state === 'waiting').map((c) => (c.ask as { command: string }).command)).toEqual(['echo a', 'echo b'])
  })

  test('Dừng một phiên chỉ huỷ thẻ máy ngoài của phiên đó, thẻ phiên khác của cùng bot vẫn chờ', async () => {
    const { cards, projector } = fake()
    const ap = new Approvals({ db, master, projector, timeoutMs: 5_000 })
    const priv = privateSession('b1'), grp = groupSession('b1', 'th-nhom')
    const p = outcome(ap.check({ ...ask('echo rieng'), session: priv }))
    const g = outcome(ap.check({ ...ask('echo nhom'), session: grp }))
    await until(() => cards.length === 2)
    // Danh sách bot đang chờ là bot thật, ở phiên nào cũng vậy.
    expect(ap.waitingBots()).toEqual(['b1'])
    ap.cancelBot(grp)
    expect(await g).toBe(CANCELLED.stopped)
    expect(ap.waitingBots()).toEqual(['b1'])
    const priCard = cards.find((c) => (c.ask as { command: string }).command === 'echo rieng')!
    await ap.answer({ cardId: priCard.id as string, userId: 'u1', decision: 'deny' })
    expect(await p).toBe(EXTERNAL_DENIED.user)
    expect(ap.waitingBots()).toEqual([])
  })

  // Khoá phiên riêng trùng id bot: chiều này là chiều bộ lọc theo bot làm sai.
  test('Dừng phiên riêng không huỷ thẻ máy ngoài của phiên nhóm cùng bot', async () => {
    const { cards, projector } = fake()
    const ap = new Approvals({ db, master, projector, timeoutMs: 5_000 })
    const priv = privateSession('b1'), grp = groupSession('b1', 'th-nhom')
    const p = outcome(ap.check({ ...ask('echo rieng'), session: priv }))
    const g = outcome(ap.check({ ...ask('echo nhom'), session: grp }))
    await until(() => cards.length === 2)
    ap.cancelBot(priv)
    expect(await p).toBe(CANCELLED.stopped)
    await new Promise((r) => setTimeout(r, 100))
    expect(cards.filter((c) => c.state === 'cancelled').map((c) => (c.ask as { command: string }).command)).toEqual(['echo rieng'])
    const grpCard = cards.find((c) => (c.ask as { command: string }).command === 'echo nhom' && c.state === 'waiting')!
    await ap.answer({ cardId: grpCard.id as string, userId: 'u1', decision: 'deny' })
    expect(await g).toBe(EXTERNAL_DENIED.user)
  })
})
