// Ghi tệp song song trên máy dùng chung: khoá theo (máy, đường dẫn thật), ghi đè tệp đã có phải đã đọc bản hiện tại, lỗi không lộ đường dẫn host.
// Đi cùng đường với tool của model: handleBridgeCall → manager → aris-hand thật.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handleBridgeCall, type BridgeCall } from '../src/computers/bridge-calls.ts'
import { guardOf, KeyedLock, SeenStore } from '../src/computers/file-guard.ts'
import { HandError } from '../src/computers/hub.ts'
import { handBin } from './hand-bin.ts'
import { groupSession, privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
let callN = 0, fileN = 0

async function mkBot(id: string, name: string, kind = 'team') {
  await db.insert(schema.bot).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name, modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never', computerKind: kind })
  await db.insert(schema.thread).values({ id: `th-${id}`, orgId: 'o1', spaceId: 's1', botId: id })
}
const tool = (botId: string, name: string, args: Record<string, unknown>, extra: { subagentId?: string; signal?: AbortSignal } = {}) =>
  handleBridgeCall({ manager: rt.computers, projector: rt.projector, db, master } as never,
    { type: 'computer.call', callId: `c${++callN}`, botId, tool: name, args, ...(extra.subagentId ? { subagentId: extra.subagentId } : {}) } as BridgeCall, extra.signal)
/** Tên tệp riêng cho mỗi test để các test không dẫm nhau. */
const fresh = (p = 'f') => `${p}-${++fileN}.txt`
const seed = (botId: string, path: string, content: string) => rt.computers.call(botId, 'fs.write', { path, content, encoding: 'utf8' }, 60_000)
const disk = async (botId: string, path: string) => (await rt.computers.call<{ content: string }>(botId, 'fs.read', { path, encoding: 'utf8' }, 60_000)).content
/** Khoá y như bridge-calls dựng: máy + đường dẫn thật do máy giải. */
const lockKey = async (botId: string, path: string) => `${await rt.computers.forBot(botId)}\0${(await rt.computers.call<{ path: string }>(botId, 'fs.resolve', { path }, 5_000)).path}`
const guard = () => guardOf(rt.computers)
const settledWithin = async (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))])

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await mkBot('a', 'An'); await mkBot('b', 'Binh'); await mkBot('p', 'Phuc', 'private')
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-fc-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000, computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() } })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('edit_file song song trên hai dòng khác nhau: 100 vòng không mất sửa đổi nào', async () => {
  let lost = 0, failed = 0
  for (let i = 0; i < 100; i++) {
    const f = fresh('sua')
    await seed('a', f, 'dong1=cu\ndong2=cu\n')
    const [ra, rb] = await Promise.all([
      tool('a', 'edit_file', { path: f, old_string: 'dong1=cu', new_string: 'dong1=AN' }),
      tool('b', 'edit_file', { path: f, old_string: 'dong2=cu', new_string: 'dong2=BINH' }),
    ])
    if (!ra.ok || !rb.ok) failed++
    const cur = await disk('a', f)
    if (!(cur.includes('dong1=AN') && cur.includes('dong2=BINH'))) lost++
  }
  expect({ lost, failed }).toEqual({ lost: 0, failed: 0 })
})

test('write_file song song cùng tệp: một bên ghi được, bên kia [CONFLICT], không bên nào thành công giả', async () => {
  const A = 'A'.repeat(512 * 1024), B = 'B'.repeat(512 * 1024)
  for (let i = 0; i < 25; i++) {
    const f = fresh('song')
    await seed('a', f, 'goc\n')
    await tool('a', 'read_file', { path: f }); await tool('b', 'read_file', { path: f })
    const rs = await Promise.all([tool('a', 'write_file', { path: f, content: A }), tool('b', 'write_file', { path: f, content: B })])
    const oks = rs.filter((r) => r.ok), bad = rs.filter((r) => !r.ok)
    expect(oks).toHaveLength(1)
    expect(bad).toHaveLength(1)
    expect(bad[0]!.text).toMatch(/^\[CONFLICT\] /)
    // Tệp là bản của bên báo thành công, nguyên vẹn.
    expect(await disk('a', f)).toBe(rs[0]!.ok ? A : B)
  }
})

test('không lỗi nào lộ đường dẫn host', async () => {
  const home = rt.processProvider!.homeOf((await rt.computers.computerIdOf('a'))!)
  const f = fresh('lo')
  await seed('a', f, 'x')
  await tool('a', 'read_file', { path: f })
  const texts: string[] = []
  const grab = (r: { ok: boolean; text: string }) => { expect(r.ok).toBe(false); texts.push(r.text) }
  grab(await tool('b', 'write_file', { path: f, content: 'y' }))                   // CONFLICT, chưa đọc
  grab(await tool('a', 'write_file', { path: '../ngoai.txt', content: 'y' }))       // ngoài thư mục máy
  grab(await tool('a', 'write_file', { path: '/etc/passwd', content: 'y' }))
  grab(await tool('a', 'edit_file', { path: 'khong-co-tep.txt', old_string: 'a', new_string: 'b' }))
  grab(await tool('a', 'edit_file', { path: f, old_string: 'khong-co-doan-nay', new_string: 'b' }))
  await tool('a', 'shell', { command: 'mkdir -p la-thu-muc-fc' })
  grab(await tool('a', 'write_file', { path: 'la-thu-muc-fc', content: 'y' }))     // ghi đè thư mục
  await seed('a', 'tep-cha-fc', 'x')
  grab(await tool('a', 'write_file', { path: 'tep-cha-fc/con.txt', content: 'y' })) // thư mục cha là tệp
  for (const x of texts) {
    expect(x, x).not.toContain(home)
    expect(x, x).not.toMatch(/\/(private|var|Users|tmp|home|folders)\//)
  }
})

test('khoá được nhả sau lỗi: lệnh kế tiếp không bị treo, không còn khoá rò', async () => {
  const f = fresh('loi')
  await seed('a', f, 'abc')
  const bad = await tool('a', 'edit_file', { path: f, old_string: 'khong-co', new_string: 'x' })
  expect(bad.ok).toBe(false)
  const bad2 = await tool('b', 'write_file', { path: f, content: 'x' }) // CONFLICT
  expect(bad2.text).toMatch(/^\[CONFLICT\]/)
  const ok = tool('a', 'edit_file', { path: f, old_string: 'abc', new_string: 'xyz' })
  expect(await settledWithin(ok, 5_000)).toBe(true)
  expect(await disk('a', f)).toBe('xyz')
  expect(guard().locks.size).toBe(0)
})

test('huỷ lúc đang chờ khoá: trả [CANCELLED], rút khỏi hàng chờ, khoá vẫn nhả đúng', async () => {
  const f = fresh('huy')
  await seed('a', f, 'abc')
  const key = await lockKey('a', f)
  const held = await guard().locks.acquire(key)
  const ac = new AbortController()
  const waiting = tool('a', 'edit_file', { path: f, old_string: 'abc', new_string: 'XXX' }, { signal: ac.signal })
  await new Promise((r) => setTimeout(r, 200))
  ac.abort()
  const r = await waiting
  expect(r.text).toMatch(/^\[CANCELLED\]/)
  // Đã huỷ từ trước khi gọi thì không chạm khoá.
  expect((await tool('a', 'edit_file', { path: f, old_string: 'abc', new_string: 'XXX' }, { signal: ac.signal })).text).toMatch(/^\[CANCELLED\]/)
  held()
  expect(guard().locks.size).toBe(0)
  expect(await disk('a', f)).toBe('abc')
  expect((await tool('a', 'edit_file', { path: f, old_string: 'abc', new_string: 'ok' })).ok).toBe(true)
})

test('a.txt, ./a.txt và d/../a.txt dùng chung một khoá', async () => {
  const f = fresh('ten')
  await seed('a', f, 'abc')
  const held = await guard().locks.acquire(await lockKey('a', f))
  const pending = [f, `./${f}`, `sub/../${f}`].map((p) => tool('a', 'edit_file', { path: p, old_string: 'abc', new_string: 'abc' }))
  expect(await settledWithin(Promise.all(pending), 400)).toBe(false)
  held()
  const rs = await Promise.all(pending)
  expect(rs.every((r) => r.ok)).toBe(true)
  expect(guard().locks.size).toBe(0)
})

test('máy khác nhau và đường dẫn khác nhau không chặn nhau', async () => {
  const f = fresh('khac')
  await seed('a', f, 'abc'); await seed('p', f, 'abc')
  const held = await guard().locks.acquire(await lockKey('a', f))
  // Máy riêng của bot p, cùng tên tệp.
  expect(await settledWithin(tool('p', 'edit_file', { path: f, old_string: 'abc', new_string: 'P' }), 5_000)).toBe(true)
  expect(await disk('p', f)).toBe('P')
  // Cùng máy, tệp khác.
  const g = fresh('khac')
  expect(await settledWithin(tool('a', 'write_file', { path: g, content: 'moi' }), 5_000)).toBe(true)
  held()
  expect(await disk('a', f)).toBe('abc')
})

test('đọc rồi ghi, ghi tệp mới, ghi hai lần liên tiếp, sửa rồi ghi: một bot không bị chặn', async () => {
  const moi = fresh('moi')
  expect((await tool('a', 'write_file', { path: moi, content: 'v1' })).ok).toBe(true)   // tệp mới, chưa đọc
  expect((await tool('a', 'write_file', { path: moi, content: 'v2' })).ok).toBe(true)   // ghi lần hai
  expect((await tool('a', 'write_file', { path: `./${moi}`, content: 'v3' })).ok).toBe(true) // cùng tệp, viết khác đi
  const f = fresh('doc')
  await seed('a', f, 'goc')
  expect((await tool('a', 'read_file', { path: f })).ok).toBe(true)
  expect((await tool('a', 'write_file', { path: f, content: 'sau-doc' })).ok).toBe(true)
  expect((await tool('a', 'edit_file', { path: f, old_string: 'sau', new_string: 'dau' })).ok).toBe(true)
  expect((await tool('a', 'write_file', { path: f, content: 'sau-sua' })).ok).toBe(true) // edit_file của chính mình không làm bản cũ đi
  expect(await disk('a', f)).toBe('sau-sua')
})

test('ghi đè tệp đã có mà chưa đọc: [CONFLICT] nói rõ phải làm gì, không ghi gì', async () => {
  const f = fresh('chua-doc')
  await seed('a', f, 'cua-nguoi-khac')
  const r = await tool('b', 'write_file', { path: f, content: 'ghi-de' })
  expect(r.ok).toBe(false)
  expect(r.text).toMatch(/^\[CONFLICT\] /)
  expect(r.text).toContain(`read_file ${f}`)
  expect(r.text).toContain('chưa ghi gì')
  expect(await disk('a', f)).toBe('cua-nguoi-khac')
  // Làm đúng lời chỉ dẫn thì qua.
  await tool('b', 'read_file', { path: f })
  expect((await tool('b', 'write_file', { path: f, content: 'ghi-de' })).ok).toBe(true)
})

test('hai phiên cùng máy: A đọc, B ghi, A ghi bản cũ nhận [CONFLICT] và phần của B còn', async () => {
  const f = fresh('hai')
  await seed('a', f, 'goc\n')
  await tool('a', 'read_file', { path: f }); await tool('b', 'read_file', { path: f })
  expect((await tool('b', 'write_file', { path: f, content: 'goc\nB\n' })).ok).toBe(true)
  const r = await tool('a', 'write_file', { path: f, content: 'goc\nA\n' })
  expect(r.text).toMatch(/^\[CONFLICT\] .*đã bị đổi/)
  expect(await disk('a', f)).toBe('goc\nB\n')
  // A đọc lại, gộp, ghi được.
  await tool('a', 'read_file', { path: f })
  expect((await tool('a', 'write_file', { path: f, content: 'goc\nB\nA\n' })).ok).toBe(true)
})

test('agent con và cha của cùng bot là hai phiên khác nhau', async () => {
  const f = fresh('con')
  await seed('a', f, 'goc')
  await tool('a', 'read_file', { path: f })
  // Con chưa đọc thì không ghi đè được dù cha đã đọc.
  expect((await tool('a', 'write_file', { path: f, content: 'con' }, { subagentId: 'sub-1' })).text).toMatch(/^\[CONFLICT\]/)
  await tool('a', 'read_file', { path: f }, { subagentId: 'sub-1' })
  expect((await tool('a', 'write_file', { path: f, content: 'con' }, { subagentId: 'sub-1' })).ok).toBe(true)
  // Cha còn giữ bản cũ.
  expect((await tool('a', 'write_file', { path: f, content: 'cha' })).text).toMatch(/^\[CONFLICT\]/)
  // Hai con khác nhau cũng tách.
  expect((await tool('a', 'write_file', { path: f, content: 'con2' }, { subagentId: 'sub-2' })).text).toMatch(/^\[CONFLICT\]/)
  expect(await disk('a', f)).toBe('con')
})

test('sổ đã-đọc có giới hạn: vượt thì bỏ khoản lâu không dùng nhất', () => {
  const s = new SeenStore(3)
  for (let i = 0; i < 10; i++) s.set(`k${i}`, `h${i}`)
  expect(s.size).toBe(3)
  expect(s.get('k0')).toBeUndefined()
  expect(s.get('k9')).toBe('h9')
  s.get('k7'); s.set('k10', 'h10') // k7 vừa dùng nên ở lại, k8 bị bỏ
  expect(s.get('k7')).toBe('h7')
  expect(s.get('k8')).toBeUndefined()
})

test('KeyedLock: tuần tự theo khoá, khoá khác không chờ, rảnh thì xoá khỏi Map', async () => {
  const l = new KeyedLock()
  const order: number[] = []
  const run = async (k: string, n: number, ms: number) => { const r = await l.acquire(k); try { await new Promise((x) => setTimeout(x, ms)); order.push(n) } finally { r() } }
  await Promise.all([run('x', 1, 30), run('x', 2, 1), run('y', 3, 1), run('x', 4, 1)])
  expect(order.filter((n) => n !== 3)).toEqual([1, 2, 4])
  expect(order.indexOf(3)).toBeLessThan(order.indexOf(1))
  expect(l.size).toBe(0)
  // Huỷ khi đang chờ: rút khỏi hàng, người sau vẫn nhận được khoá, Map sạch.
  const first = await l.acquire('z')
  const ac = new AbortController()
  const gone = l.acquire('z', ac.signal)
  const after = l.acquire('z')
  ac.abort()
  await expect(gone).rejects.toMatchObject({ code: 'CANCELLED' })
  first()
  ;(await after)()
  expect(l.size).toBe(0)
})

test('tệp read_file không đọc nổi (trên 1 MB, không phải UTF-8, trên 10 MB) ghi đè được mà không cần đọc', async () => {
  const big = fresh('lon'), latin = fresh('latin1'), huge = fresh('khung')
  await seed('a', big, 'x'.repeat(2 << 20))
  await tool('a', 'shell', { command: `printf 'caf\\351\\n' > ${latin}; head -c 11000000 /dev/zero | tr '\\0' a > ${huge}` })
  // Đúng là read_file không đọc được ba tệp này.
  for (const f of [big, latin, huge]) expect((await tool('b', 'read_file', { path: f })).ok).toBe(false)
  for (const f of [big, latin, huge]) {
    const r = await tool('b', 'write_file', { path: f, content: 'moi\n' })
    expect(r, `${f}: ${r.text}`).toMatchObject({ ok: true })
    expect(await disk('b', f)).toBe('moi\n')
  }
  // Tệp đọc được vẫn được bảo vệ.
  const ok = fresh('doc-duoc')
  await seed('a', ok, 'x')
  expect((await tool('b', 'write_file', { path: ok, content: 'y' })).text).toMatch(/^\[CONFLICT\]/)
}, 60_000)

test('read_file từng trang: phủ hết các dòng mới tính là đã đọc; đọc hở thì vẫn [CONFLICT]', async () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `dong ${i}`).join('\n')
  const f = fresh('trang')
  await seed('a', f, lines)
  await tool('b', 'read_file', { path: f })                    // 400 dòng đầu
  const part = await tool('b', 'write_file', { path: f, content: 'x' })
  expect(part.text).toMatch(/^\[CONFLICT\] .*đọc hết tệp.*offset/)
  await tool('b', 'read_file', { path: f, offset: 400 })
  expect((await tool('b', 'write_file', { path: f, content: 'x' })).text).toMatch(/^\[CONFLICT\]/)
  await tool('b', 'read_file', { path: f, offset: 800 })       // trang cuối: đã phủ liền 0..1000
  expect((await tool('b', 'write_file', { path: f, content: 'y' })).ok).toBe(true)
  // Đọc hở (bỏ qua đoạn giữa) không đủ.
  const g = fresh('ho')
  await seed('a', g, lines)
  await tool('b', 'read_file', { path: g, limit: 100 })
  await tool('b', 'read_file', { path: g, offset: 500, limit: 500 })
  expect((await tool('b', 'write_file', { path: g, content: 'x' })).text).toMatch(/^\[CONFLICT\]/)
  // Một lần đọc với limit đủ lớn là đủ.
  await tool('b', 'read_file', { path: g, limit: 5000 })
  expect((await tool('b', 'write_file', { path: g, content: 'z' })).ok).toBe(true)
})

test('chờ khoá quá hạn thì báo bận, không ghi; huỷ vẫn trả ngay; người giữ khoá xong bình thường', async () => {
  const f = fresh('ban')
  await seed('a', f, 'goc')
  await tool('a', 'read_file', { path: f })
  let open!: () => void
  const gate = new Promise<void>((r) => { open = r })
  const orig = rt.computers.call.bind(rt.computers)
  // Người giữ khoá bị kẹt ở fs.write, như đang chờ thẻ duyệt máy ngoài.
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation((async (...args: Parameters<typeof orig>) => {
    if (args[1] === 'fs.write' && (args[2] as { path?: string }).path === f && (args[2] as { content?: string }).content === 'cua-nguoi-giu') await gate
    return orig(...args)
  }) as never)
  const g = guard()
  const old = g.waitMs
  g.waitMs = 300
  try {
    const holder = tool('a', 'write_file', { path: f, content: 'cua-nguoi-giu' })
    await new Promise((r) => setTimeout(r, 300))
    const t0 = Date.now()
    const busy = await tool('b', 'edit_file', { path: f, old_string: 'goc', new_string: 'khac' })
    expect(Date.now() - t0).toBeLessThan(3_000)
    expect(busy.ok).toBe(false)
    expect(busy.text).toMatch(/^\[BUSY\] .*chưa ghi gì.*Thử lại/)
    // Huỷ lúc đang chờ thì trả ngay, dù hạn còn dài.
    g.waitMs = 60_000
    const ac = new AbortController()
    const waiting = tool('b', 'edit_file', { path: f, old_string: 'goc', new_string: 'khac' }, { signal: ac.signal })
    await new Promise((r) => setTimeout(r, 100))
    const t1 = Date.now(); ac.abort()
    expect((await waiting).text).toMatch(/^\[CANCELLED\]/)
    expect(Date.now() - t1).toBeLessThan(500)
    open()
    expect((await holder).ok).toBe(true)
  } finally { g.waitMs = old; spy.mockRestore(); open() }
  expect(await disk('a', f)).toBe('cua-nguoi-giu')
  expect(guard().locks.size).toBe(0)
})

test('không xác định được đường dẫn thật thì không ghi, không khoá theo đoán', async () => {
  const f = fresh('resolve')
  await seed('a', f, 'goc')
  const orig = rt.computers.call.bind(rt.computers)
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation((async (...args: Parameters<typeof orig>) => {
    if (args[1] === 'fs.resolve') return {}
    return orig(...args)
  }) as never)
  try {
    for (const r of [await tool('a', 'write_file', { path: f, content: 'x' }), await tool('a', 'edit_file', { path: f, old_string: 'goc', new_string: 'x' })]) {
      expect(r.ok).toBe(false)
      expect(r.text).not.toMatch(/^\[CONFLICT\]/)
      expect(r.text).toContain('chưa ghi gì')
    }
    spy.mockImplementation((async (...args: Parameters<typeof orig>) => { if (args[1] === 'fs.resolve') throw new HandError('PATH_OUTSIDE_ROOT', 'đường dẫn nằm ngoài thư mục của máy'); return orig(...args) }) as never)
    expect((await tool('a', 'write_file', { path: '/etc/x', content: 'x' })).text).toMatch(/^\[PATH_OUTSIDE_ROOT\]/)
  } finally { spy.mockRestore() }
  expect(await disk('a', f)).toBe('goc')
  expect(guard().locks.size).toBe(0)
})

test('cùng một bot ở hai phiên: sổ đã-đọc tách theo phiên, phiên nhóm chưa đọc thì không ghi đè được tệp phiên riêng đã đọc', async () => {
  const f = fresh('phien')
  await seed('a', f, 'goc\n')
  const P = privateSession('a'), G = groupSession('a', 'th-nhom')
  const as = (session: string, name: string, args: Record<string, unknown>) =>
    handleBridgeCall({ manager: rt.computers, projector: rt.projector, db, master } as never, { type: 'computer.call', callId: `c${++callN}`, botId: 'a', session, tool: name, args } as BridgeCall)
  expect((await as(P, 'read_file', { path: f })).ok).toBe(true)
  const g = await as(G, 'write_file', { path: f, content: 'nhom' })
  expect(g.ok).toBe(false)
  expect(g.text).toMatch(/^\[CONFLICT\]/)
  expect((await as(P, 'write_file', { path: f, content: 'rieng' })).ok).toBe(true)
  expect(await disk('a', f)).toBe('rieng')
})
