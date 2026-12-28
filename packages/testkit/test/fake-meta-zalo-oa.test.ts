import { createHash, createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startFakeMeta, startFakeZaloOa, type FakeMeta, type FakeZaloOa } from '../src/index.ts'

let meta: FakeMeta, zo: FakeZaloOa
const got: Array<{ path: string; headers: Record<string, string | string[] | undefined>; body: string }> = []
let hook = ''
beforeAll(async () => {
  meta = await startFakeMeta(); zo = await startFakeZaloOa()
  const s = createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c }); req.on('end', () => { got.push({ path: req.url ?? '', headers: req.headers, body: b }); res.end('ok') }) })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  hook = `http://127.0.0.1:${(s.address() as AddressInfo).port}`
})
afterAll(async () => { await meta.close(); await zo.close() })

test('Meta giả: đăng nhập trả code về redirect_uri; đổi code một lần; token dài hạn; /me/accounts có Page + Instagram', async () => {
  const r = await fetch(`${meta.dialogUrl}?client_id=${meta.appId}&redirect_uri=${encodeURIComponent('http://localhost:5190/cb')}&state=S1&response_type=code`, { redirect: 'manual' })
  const loc = new URL(r.headers.get('location')!)
  expect(loc.origin + loc.pathname).toBe('http://localhost:5190/cb'); expect(loc.searchParams.get('state')).toBe('S1')
  const code = loc.searchParams.get('code')!
  const ex = (c: string) => fetch(`${meta.url}/oauth/access_token?client_id=${meta.appId}&client_secret=${meta.appSecret}&redirect_uri=${encodeURIComponent('http://localhost:5190/cb')}&code=${c}`).then((x) => x.json())
  const short = (await ex(code)).access_token as string
  expect((await ex(code)).error.code).toBe(100)
  const long = (await (await fetch(`${meta.url}/oauth/access_token?grant_type=fb_exchange_token&client_id=${meta.appId}&client_secret=${meta.appSecret}&fb_exchange_token=${short}`)).json()).access_token
  const pages = (await (await fetch(`${meta.url}/me/accounts?access_token=${long}`)).json()).data
  expect(pages[0]).toMatchObject({ id: '1001', name: 'An Phát Shop', instagram_business_account: { id: '17841400000000001', username: 'anphat.shop' } })
  meta.deny(true)
  const d = await fetch(`${meta.dialogUrl}?client_id=${meta.appId}&redirect_uri=${encodeURIComponent('http://localhost:5190/cb')}&state=S2`, { redirect: 'manual' })
  expect(new URL(d.headers.get('location')!).searchParams.get('error')).toBe('access_denied')
})

test('Meta giả: Send API ghi tin, lỗi theo failNext; webhook ký đúng HMAC', async () => {
  const send = (body: unknown) => fetch(`${meta.url}/me/messages?access_token=page-token-1001`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await (await send({ recipient: { id: 'psid-1' }, messaging_type: 'RESPONSE', message: { text: 'chào' } })).json()).message_id).toMatch(/^m_/)
  expect(meta.sent.at(-1)).toMatchObject({ recipient: 'psid-1', messagingType: 'RESPONSE', text: 'chào' })
  meta.failNext({ code: 10, subcode: 2018278 })
  expect((await (await send({ recipient: { id: 'psid-1' }, message: { text: 'x' } })).json()).error).toMatchObject({ code: 10, error_subcode: 2018278 })
  meta.webhookUrl = `${hook}/hook/meta`
  await meta.dm({ pageId: '1001', psid: 'psid-1', text: 'Shop ơi' })
  const w = got.at(-1)!
  expect(w.headers['x-hub-signature-256']).toBe(`sha256=${createHmac('sha256', meta.appSecret).update(w.body).digest('hex')}`)
  expect(JSON.parse(w.body)).toMatchObject({ object: 'page', entry: [{ id: '1001', messaging: [{ sender: { id: 'psid-1' }, message: { text: 'Shop ơi' } }] }] })
})

test('Zalo OA giả: PKCE S256 bắt buộc khớp; làm mới mã dùng một lần; mã cũ bị từ chối -216', async () => {
  const verifier = 'v'.repeat(43), challenge = createHash('sha256').update(verifier).digest('base64url')
  const r = await fetch(`${zo.oauthUrl}/oa/permission?app_id=${zo.appId}&redirect_uri=${encodeURIComponent('http://localhost:5190/zcb')}&code_challenge=${challenge}&state=Z1`, { redirect: 'manual' })
  const loc = new URL(r.headers.get('location')!)
  expect(loc.searchParams.get('oa_id')).toBe(zo.oa.id)
  const tok = (form: Record<string, string>) => fetch(`${zo.oauthUrl}/oa/access_token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', secret_key: zo.appSecret }, body: new URLSearchParams({ app_id: zo.appId, ...form }) }).then((x) => x.json())
  expect((await tok({ code: loc.searchParams.get('code')!, grant_type: 'authorization_code', code_verifier: 'sai' })).error).toBeLessThan(0)
  const r2 = await fetch(`${zo.oauthUrl}/oa/permission?app_id=${zo.appId}&redirect_uri=${encodeURIComponent('http://localhost:5190/zcb')}&code_challenge=${challenge}&state=Z2`, { redirect: 'manual' })
  const t1 = await tok({ code: new URL(r2.headers.get('location')!).searchParams.get('code')!, grant_type: 'authorization_code', code_verifier: verifier })
  expect(t1).toMatchObject({ access_token: zo.access, refresh_token: zo.refresh, expires_in: '90000' })
  const t2 = await tok({ refresh_token: t1.refresh_token, grant_type: 'refresh_token' })
  expect((await tok({ refresh_token: t1.refresh_token, grant_type: 'refresh_token' })).error).toBe(-14014)
  const info = (a: string) => fetch(`${zo.apiUrl}/v2.0/oa/getoa`, { headers: { access_token: a } }).then((x) => x.json())
  expect((await info(t1.access_token)).error).toBe(-216)
  expect((await info(t2.access_token)).data).toMatchObject({ oa_id: zo.oa.id, name: 'An Phát CSKH' })
  expect(zo.calls).toMatchObject({ exchange: 1, refresh: 1 })
})

test('Zalo OA giả: webhook ký mac = sha256(app_id + thân + timestamp + secret)', async () => {
  zo.webhookUrl = `${hook}/hook/zalo-oa`
  await zo.dm({ userId: 'zu-1', text: 'Shop ơi', at: 1_794_500_000_000 })
  const w = got.at(-1)!
  const b = JSON.parse(w.body)
  expect(b).toMatchObject({ event_name: 'user_send_text', timestamp: '1794500000000', sender: { id: 'zu-1' }, recipient: { id: zo.oa.id }, message: { text: 'Shop ơi' } })
  expect(w.headers['x-zevent-signature']).toBe(`mac=${createHash('sha256').update(`${zo.appId}${w.body}${b.timestamp}${zo.appSecret}`).digest('hex')}`)
})
