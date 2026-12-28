import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, putSecret, runMigrations, schema, type Db } from '@aris/db'
import { buildRedactor, Redactors, withKeys } from '../src/secrets/redact.ts'

const b64 = (s: string) => Buffer.from(s).toString('base64')

test('che dạng thường, base64, base64 không padding, URL-safe, URL-encoded', () => {
  const v = 'tok?en+/ü 12'
  const r = buildRedactor([{ name: 'api', value: v }])
  const tag = '[bí mật: api]'
  expect(r(`x ${v} y`)).toBe(`x ${tag} y`)
  expect(r(`b=${b64(v)}`)).toBe(`b=${tag}`)
  expect(r(`b=${b64(v).replace(/=+$/, '')}.`)).toBe(`b=${tag}.`)
  expect(r(`u=${Buffer.from(v).toString('base64url')}`)).toBe(`u=${tag}`)
  expect(r(`q=${encodeURIComponent(v)}&`)).toBe(`q=${tag}&`)
  expect(r(`q=${encodeURIComponent(v).replace(/%20/g, '+')}&`)).toBe(`q=${tag}&`)
})

test('echo $X | base64 (có xuống dòng) không còn phần mã hoá đầy đủ của giá trị', () => {
  const v = 'LEAK-1234567890abcdef'
  const out = buildRedactor([{ name: 'x', value: v }])(b64(`${v}\n`))
  expect(out).toContain('[bí mật: x]')
  expect(out).not.toContain(b64(v).slice(0, 24))
})

test('giá trị chồng lên nhau: che cả vùng, giá trị dài hơn được ưu tiên', () => {
  const r = buildRedactor([{ name: 'a', value: 'abcdef' }, { name: 'b', value: 'defghi' }, { name: 'dai', value: 'abcdefXYZ' }])
  expect(r('--abcdefghi--')).toBe('--[bí mật: a]--')
  expect(r('abcdefXYZ')).toBe('[bí mật: dai]')
  expect(r('abcdefghi')).not.toMatch(/ghi|abc/)
})

test('không che chuỗi dưới 4 ký tự; không có bí mật thì giữ nguyên', () => {
  expect(buildRedactor([{ name: 'n', value: 'abc' }])('abc abc')).toBe('abc abc')
  expect(buildRedactor([])('abc')).toBe('abc')
})

// Khoá giả ghép lúc chạy (không để nguyên chuỗi trong mã).
const fakeKey = (prefix: string, n: number) => `${prefix}${Array.from({ length: n }, (_, i) => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[(i * 7) % 62]).join('')}`

test('withKeys: che giá trị đã lưu rồi khoá theo tiền tố; chạy lại vẫn như cũ', () => {
  const r = withKeys(buildRedactor([{ name: 'api', value: 'LEAK-gia-tri-1' }]))
  const k = fakeKey('ghp_', 36)
  const once = r(`a LEAK-gia-tri-1 b ${k} c`)
  expect(once).toBe('a [bí mật: api] b [khoá bị che · 40 ký tự] c')
  expect(r(once)).toBe(once)
})

test('holdFrom: giữ từ phần đầu dở của mọi dạng giá trị, lùi điểm cắt khỏi một lần xuất hiện đủ; giá trị dưới REDACT_MIN không giữ', () => {
  const V = 'LEAK-gia-tri-cua-kho-123', B64 = Buffer.from(V).toString('base64')
  const r = withKeys(buildRedactor([{ name: 'kho', value: V }, { name: 'ngan', value: 'abc' }]))
  const h = r.holdFrom!
  expect(h('mã kho LEA')).toBe('mã kho '.length)
  expect(h(`mã kho ${V.slice(0, 23)}`)).toBe('mã kho '.length)
  expect(h(`b64=${B64.slice(0, 10)}`)).toBe('b64='.length)
  expect(h(`mã kho ${V}`)).toBe(`mã kho ${V}`.length)
  expect(h(`mã kho ${V} xong`, 'mã kho LEAK'.length)).toBe('mã kho '.length)
  expect(h('chữ thường ab')).toBe('chữ thường ab'.length)
  expect(h('hết bằng L')).toBe('hết bằng '.length)
  expect(buildRedactor([{ name: 'ngan', value: 'abc' }]).holdFrom).toBeUndefined()
})

test('holdFrom nhanh: 100 bí mật 64 ký tự, bản nháp 200k ký tự, dưới 20 ms', () => {
  const secrets = Array.from({ length: 100 }, (_, i) => ({ name: `s${i}`, value: `${String(i).padStart(3, '0')}${'x'.repeat(30)}${'y'.repeat(31)}` }))
  const r = withKeys(buildRedactor(secrets))
  const draft = `${'Báo cáo doanh số tuần này. '.repeat(7500)}${secrets[42]!.value.slice(0, 40)}`.slice(-200_000)
  r.holdFrom!(draft)
  const t = performance.now()
  const at = r.holdFrom!(draft)
  expect(performance.now() - t).toBeLessThan(20)
  expect(at).toBe(draft.length - 40)
})

describe('Redactors (DB)', () => {
  const master = randomBytes(32)
  let t: TestDatabase, db: Db, end: () => Promise<void>
  beforeAll(async () => {
    t = await createTestDatabase(); await runMigrations(t.ownerUrl)
    const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
    await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
    await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
    await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
    await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
    await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
    await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'api-key', value: 'LEAK-da-luu-123', createdBy: 'u1' }))
  })
  afterAll(async () => { await end?.(); await t?.drop() })

  test('forBot che cả bí mật đã lưu lẫn khoá ghp_ lạ; forUser (chữ người gõ) chỉ che giá trị đã lưu', async () => {
    const rs = new Redactors({ db, master })
    const k = fakeKey('ghp_', 36)
    const text = `lưu LEAK-da-luu-123, lạ ${k}`
    expect((await rs.forBot('b1'))(text)).toBe('lưu [bí mật: api-key], lạ [khoá bị che · 40 ký tự]')
    expect((await rs.forUser('b1'))(text)).toBe(`lưu [bí mật: api-key], lạ ${k}`)
    // Bridge gọi secrets.redact cho output tool: cùng bộ che của forBot.
    const r = await rs.handleCall('space:s1', { callId: 'c1', botId: 'b1', args: { texts: [text] } })
    expect(r).toMatchObject({ ok: true })
    expect(JSON.parse((r as { text: string }).text)).toEqual(['lưu [bí mật: api-key], lạ [khoá bị che · 40 ký tự]'])
  })
})
