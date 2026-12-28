import { expect, test } from 'vitest'
import { FAKE_QR, FakeZalo, type FakeZaloRaw } from '../src/index.ts'

const flush = () => new Promise((r) => setTimeout(r, 5))
const B = { uid: '9000000002', name: 'An Phát CSKH', phone: '84987654321' }
type Live = { message(m: FakeZaloRaw): void; old(): void; group(): void; ready(): void; closed(code: number): void; error(): void }
function listener(log: string[], tag: string): Live {
  return { message: (m) => log.push(`${tag}:${m.content}`), old: () => {}, group: () => {}, ready: () => {}, closed: (c) => log.push(`${tag}:closed:${c}`), error: () => {} }
}

test('nhiều tài khoản: đăng nhập đúng uid, uid lạ là lỗi auth, tin và kick chỉ tới đúng tài khoản', async () => {
  const fake = new FakeZalo()
  fake.addAccount(B)
  expect([...fake.accounts.keys()]).toEqual(['9000000001', '9000000002'])
  const a = await fake.login({ uid: '9000000001', cookie: [], imei: 'ia', userAgent: 'u' })
  const b = await fake.login({ uid: B.uid, cookie: [], imei: 'ib', userAgent: 'u' })
  await expect(fake.login({ uid: '123', cookie: [], imei: 'i', userAgent: 'u' })).rejects.toMatchObject({ kind: 'auth' })
  expect(await b.account()).toEqual(B)
  expect(b.credentials()).toMatchObject({ uid: B.uid, imei: 'ib' })
  const log: string[] = []
  a.listen(listener(log, 'A')); b.listen(listener(log, 'B'))
  fake.dm({ fromUid: 'k1', name: 'Khách', text: 'gửi A', to: '9000000001' })
  fake.dm({ fromUid: 'k1', name: 'Khách', text: 'gửi B', to: B.uid })
  fake.dm({ fromUid: 'k1', name: 'Khách', text: 'mặc định' })
  fake.kick(3000, '9000000001')
  fake.dm({ fromUid: 'k1', name: 'Khách', text: 'B vẫn nghe', to: B.uid })
  expect(log).toEqual(['A:gửi A', 'B:gửi B', 'A:mặc định', 'A:closed:3000', 'B:B vẫn nghe'])
  expect(fake.connected('9000000001')).toBe(false)
  expect(fake.connected(B.uid)).toBe(true)
  await a.sendText('k1', false, 'từ A'); await b.sendText('k1', false, 'từ B')
  expect(fake.sent.map((s) => [s.fromUid, s.text])).toEqual([['9000000001', 'từ A'], [B.uid, 'từ B']])
})

test('failLoginFor chỉ làm hỏng đăng nhập của đúng tài khoản', async () => {
  const fake = new FakeZalo()
  fake.addAccount(B)
  fake.failLoginFor.set(B.uid, 'auth')
  await expect(fake.login({ uid: B.uid, cookie: [], imei: 'i', userAgent: 'u' })).rejects.toMatchObject({ kind: 'auth' })
  await expect(fake.login({ uid: '9000000001', cookie: [], imei: 'i', userAgent: 'u' })).resolves.toBeTruthy()
  expect(fake.logins).toEqual([{ uid: '9000000001', imei: 'i' }])
})

test('đặt account là đổi tài khoản mặc định (giữ tài khoản cũ đăng nhập được)', async () => {
  const fake = new FakeZalo()
  fake.account = B
  expect(fake.account).toEqual(B)
  await expect(fake.login({ uid: '9000000001', cookie: [], imei: 'i', userAgent: 'u' })).resolves.toBeTruthy()
})

test('nhiều lượt quét mở cùng lúc: mỗi lượt một id, chọn lượt và tài khoản khi quét, xác nhận', async () => {
  const fake = new FakeZalo()
  fake.addAccount(B)
  const ev1: unknown[] = [], ev2: unknown[] = []
  const q1 = fake.loginQr((e) => ev1.push(e))
  const q2 = fake.loginQr((e) => ev2.push(e))
  await flush()
  expect(q1.id).not.toBe(q2.id)
  expect(fake.qrIds).toEqual([q1.id, q2.id])
  expect(ev1).toEqual([{ type: 'qr', image: FAKE_QR }])
  fake.scan(B.uid, { qr: q2.id })
  fake.confirm(B.uid, { qr: q2.id })
  expect(ev2).toEqual([{ type: 'qr', image: FAKE_QR }, { type: 'scanned', name: B.name }])
  const c2 = await q2.done
  expect(await c2.account()).toEqual(B)
  expect(fake.qrIds).toEqual([q1.id])
  fake.scan(); fake.confirm()
  const c1 = await q1.done
  expect((await c1.account()).uid).toBe('9000000001')
  expect(ev1.at(-1)).toEqual({ type: 'scanned', name: 'An Phát Shop' })
  // Mỗi lượt quét sinh imei riêng (lượt đầu giữ 'imei-gia' như bản một tài khoản).
  expect(c1.credentials().imei).toBe('imei-gia')
  expect(c2.credentials().imei).not.toBe('imei-gia')
  expect(fake.qrOpen).toBe(false)
  expect(fake.logins).toEqual([])
})

test('huỷ một lượt không đụng lượt khác', async () => {
  const fake = new FakeZalo()
  const q1 = fake.loginQr(() => {})
  const q2 = fake.loginQr(() => {})
  q1.abort()
  await expect(q1.done).rejects.toMatchObject({ kind: 'aborted' })
  expect(fake.qrIds).toEqual([q2.id])
  fake.confirm()
  await expect(q2.done).resolves.toBeTruthy()
})

test('cookie và tin cũ theo từng tài khoản', async () => {
  const z = new FakeZalo()
  z.addAccount({ uid: 'b', name: 'B', phone: null })
  expect(z.cookieOf('b')).not.toEqual(z.cookie)
  const ca = await z.login({ uid: z.account.uid, cookie: [], imei: 'i', userAgent: 'u' })
  const cb = await z.login({ uid: 'b', cookie: [], imei: 'i', userAgent: 'u' })
  expect(ca.credentials().cookie).toEqual(z.cookie)
  expect(cb.credentials().cookie).toEqual(z.cookieOf('b'))
  z.old = [z.raw({ threadId: 'k-a' })]
  z.olds.set('b', [z.raw({ threadId: 'k-b' })])
  const got: Record<string, string[]> = {}
  const listen = (c: typeof ca, k: string) => c.listen({ message() {}, old: (ms) => { got[k] = ms.map((m) => m.threadId) }, group() {}, ready() {}, closed() {}, error() {} })
  listen(ca, 'a'); listen(cb, 'b')
  ca.requestOld(false, null); cb.requestOld(false, null)
  await new Promise((r) => setTimeout(r, 10))
  expect(got).toEqual({ a: ['k-a'], b: ['k-b'] })
})

test('cổng điều khiển: lệnh lạ hoặc tên thuộc tính Object là 404; lệnh ném lỗi là 400', async () => {
  const z = new FakeZalo()
  const s = await z.serve(0)
  try {
    const post = (op: string, body: unknown = {}) => fetch(`${s.url}/_ctl/${op}`, { method: 'POST', body: JSON.stringify(body) })
    expect((await post('khong_co')).status).toBe(404)
    expect((await post('toString')).status).toBe(404)
    expect((await post('kick', { uid: 'khong-co' })).status).toBe(200)
    expect((await post('scan', { uid: 'khong-co' })).status).toBe(200) // chưa có lượt mở: không làm gì
    z.loginQr(() => {})
    expect((await post('scan', { uid: 'khong-co' })).status).toBe(400)
  } finally { await s.close() }
})
