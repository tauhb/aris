import { afterAll, beforeAll, expect, test } from 'vitest'
import { startFakeApi, type FakeApi } from '@aris/testkit'
import type { ApiOperation, ApiSpec } from '@aris/db'
import type { SourceNet } from '@aris/contracts/source-egress'
import { API_CUT_NOTE, apiSecrets, buildRequest, callApi, derivedKind, graphqlDocument, scrubSecrets } from '../src/connectors/api-call.ts'
import { kindOf } from '../src/connectors/kinds.ts'

const KHO: ApiSpec = { baseUrl: 'https://kho.anphat.test/v1?tenant=ap', auth: { type: 'api_key', in: 'header', name: 'X-Api-Key' }, operations: [] }
const GET_STOCK: ApiOperation = { id: 'get_stock_by_sku', name: 'Tra tồn', description: '', kind: 'read', enabled: true, method: 'GET', path: '/stock/{sku}',
  params: { type: 'object', required: ['sku'], properties: {} }, bind: { path: ['sku'], query: ['warehouse', 'tag'], header: ['X-Request-Id', 'Authorization', 'X-Api-Key'], body: false } }
const CREATE: ApiOperation = { id: 'create_export', name: 'Tạo phiếu', description: '', kind: 'write', enabled: true, method: 'POST', path: '/exports',
  params: { type: 'object', required: ['body'], properties: {} }, bind: { path: [], query: [], header: [], body: true } }
const RATE: ApiOperation = { id: 'rate', name: 'rate', description: '', kind: 'read', enabled: true, params: { type: 'object' },
  graphql: { op: 'query', field: 'rate', args: [{ name: 'code', type: 'String!' }, { name: 'day', type: 'String' }], selection: 'code value source { name url }' } }

test('buildRequest REST: điền path (mã hoá), giữ query của địa chỉ gốc, query mảng, header tham số; khoá gắn sau cùng nên tham số không đè được', () => {
  const r = buildRequest(KHO, GET_STOCK, { sku: 'A/1 b', warehouse: 'HN', tag: ['x', 'y'], 'X-Request-Id': 'r1\nX-Bad: 1', Authorization: 'Bearer gia' }, 'sk-kho-1234')
  expect(r.method).toBe('GET')
  expect(r.url).toBe('https://kho.anphat.test/v1/stock/A%2F1%20b?tenant=ap&warehouse=HN&tag=x&tag=y')
  expect(r.headers['x-request-id']).toBe('r1 X-Bad: 1')
  expect(r.headers.authorization).toBeUndefined()
  expect(r.headers['x-api-key']).toBe('sk-kho-1234')
  expect(r.secretHeaders).toEqual(['x-api-key'])
  expect(() => buildRequest(KHO, GET_STOCK, {}, 'k')).toThrow('thiếu tham số sku')
  expect(() => buildRequest(KHO, GET_STOCK, { sku: '1' }, null)).toThrow('nguồn cần khoá mà chưa có khoá')
  expect(() => buildRequest(KHO, GET_STOCK, { sku: '..' }, 'k')).toThrow('tham số sku không hợp lệ')
  expect(buildRequest(KHO, GET_STOCK, { sku: '1', 'X-Request-Id': 'a\u0000b' }, 'k').headers['x-request-id']).toBe('a b')
  expect(buildRequest(KHO, GET_STOCK, { sku: '1', 'X-Api-Key': 'gia' }, 'that').headers['x-api-key']).toBe('that')
})

test('buildRequest REST: thân JSON; thiếu thân bắt buộc thì báo; khoá trong query, bearer, basic', () => {
  const r = buildRequest({ ...KHO, auth: { type: 'bearer' } }, CREATE, { body: { lines: [{ sku: 'A1', qty: 2 }] } }, 'tok')
  expect(r).toMatchObject({ method: 'POST', body: '{"lines":[{"sku":"A1","qty":2}]}', headers: { 'content-type': 'application/json', authorization: 'Bearer tok' } })
  expect(() => buildRequest(KHO, CREATE, {}, 'k')).toThrow('thiếu tham số body')
  expect(buildRequest({ ...KHO, auth: { type: 'api_key', in: 'query', name: 'api_key' } }, GET_STOCK, { sku: '1' }, 'q1').url).toContain('api_key=q1')
  expect(buildRequest({ ...KHO, auth: { type: 'basic' } }, GET_STOCK, { sku: '1' }, 'lan:mk').headers.authorization).toBe(`Basic ${Buffer.from('lan:mk').toString('base64')}`)
})

test('graphqlDocument: biến theo đối số, chọn mặc định; select của bot dựng cây; đường dẫn sai và tên lạ thì từ chối', () => {
  expect(graphqlDocument(RATE)).toBe('query Aris($code: String!, $day: String) { rate(code: $code, day: $day) { code value source { name url } } }')
  expect(graphqlDocument(RATE, ['code', 'source.owner.name', 'source.url'])).toBe('query Aris($code: String!, $day: String) { rate(code: $code, day: $day) { code source { owner { name } url } } }')
  expect(() => graphqlDocument(RATE, ['code } mutation { x'])).toThrow('select sai dạng')
  expect(() => graphqlDocument({ ...RATE, graphql: { ...RATE.graphql!, field: 'rate { __schema' } })).toThrow('thao tác GraphQL không hợp lệ')
  const r = buildRequest({ baseUrl: 'https://ty-gia.test/graphql', auth: { type: 'none' }, operations: [] }, RATE, { code: 'USD', select: ['value'] }, null)
  expect(r.method).toBe('POST')
  expect(JSON.parse(r.body!)).toEqual({ query: 'query Aris($code: String!, $day: String) { rate(code: $code, day: $day) { value } }', variables: { code: 'USD' } })
  expect(() => buildRequest({ baseUrl: 'https://ty-gia.test/graphql', auth: { type: 'none' }, operations: [] }, RATE, {}, null)).toThrow('thiếu tham số code')
})

test('kindOf: nguồn API đọc trường kind của thao tác; thiếu thì là ghi', () => {
  expect(kindOf('openapi', { name: 'x', kind: 'read' })).toBe('read')
  expect(kindOf('graphql', { name: 'x' })).toBe('write')
  expect(kindOf('openapi', { name: 'x', kind: 'gi-do' })).toBe('write')
})

let api: FakeApi
const net = (): SourceNet => ({ allow: ['127.0.0.1/32'], self: { cidrs: [], hostPorts: [] }, alwaysBlocked: () => false, lookup: async () => ['127.0.0.1'] })
beforeAll(async () => { api = await startFakeApi() })
afterAll(async () => { await api.close() })

test('callApi: 401/403 báo reauth; 429 kèm Retry-After; 5xx báo rõ, không tự gọi lại; quá 1 MB thì cắt và ghi chú', async () => {
  const spec: ApiSpec = { ...KHO, baseUrl: `http://kho.thu.test:${api.port}/v1` }
  const go = () => callApi({ spec, op: GET_STOCK, args: { sku: 'A1' }, secret: 'sk-kho-1234', net: net(), label: 'Kho hàng nội bộ' })
  api.reply(() => ({ status: 401, body: '{}' }))
  expect(await go()).toMatchObject({ ok: false, reauth: true, sent: true })
  api.reply(() => ({ status: 429, headers: { 'retry-after': '7' }, body: '' }))
  expect((await go()).text).toBe('[RATE_LIMITED] Kho hàng nội bộ báo gọi quá nhiều. Thử lại sau 7 giây (Retry-After: 7).')
  const before = api.calls.length
  api.reply(() => ({ status: 503, body: 'bảo trì' }))
  const r5 = await callApi({ spec: { ...spec, auth: { type: 'bearer' } }, op: CREATE, args: { body: {} }, secret: 't', net: net(), label: 'Kho hàng nội bộ' })
  expect(r5.ok).toBe(false)
  expect(r5.text).toContain('[HTTP_503]')
  expect(api.calls.length).toBe(before + 1)
  api.reply(() => ({ status: 200, body: Buffer.alloc(1_000_100, 97) }))
  const big = await go()
  expect(big.ok).toBe(true)
  expect(big.text.endsWith(API_CUT_NOTE)).toBe(true)
  api.reply(null)
})

test('callApi: địa chỉ nội bộ chưa mở thì DENIED, không gửi; tham số thiếu thì BAD_PARAMS, không gửi', async () => {
  const spec: ApiSpec = { ...KHO, baseUrl: `http://kho.thu.test:${api.port}/v1` }
  const before = api.calls.length
  expect(await callApi({ spec, op: GET_STOCK, args: { sku: 'A1' }, secret: 'k', net: { ...net(), allow: [] }, label: 'Kho' })).toEqual({ ok: false, sent: false, text: '[DENIED] Địa chỉ nội bộ bị chặn' })
  expect(await callApi({ spec, op: GET_STOCK, args: {}, secret: 'k', net: net(), label: 'Kho' })).toEqual({ ok: false, sent: false, text: '[BAD_PARAMS] thiếu tham số sku' })
  expect(api.calls.length).toBe(before)
})

const KEY = 'QZ9QZ8QZ7QZ6QZ5QZ4QZ3QZ2'
/** Không đoạn nào dài 4 ký tự của khoá nằm trong văn bản. */
const noPiece = (text: string, key = KEY) => { for (let i = 0; i + 4 <= key.length; i++) expect(text).not.toContain(key.slice(i, i + 4)) }

test('callApi: khoá API chép lại trong lỗi 5xx, vắt qua mốc cắt 2000, không lộ phần nào', async () => {
  const spec: ApiSpec = { ...KHO, baseUrl: `http://kho.thu.test:${api.port}/v1` }
  for (const pad of [1990, 1995, 2000 - KEY.length, 1980]) {
    api.reply(() => ({ status: 503, body: `${'x'.repeat(pad)}${KEY}${'y'.repeat(50)}` }))
    const r = await callApi({ spec, op: GET_STOCK, args: { sku: 'A1' }, secret: KEY, net: net(), label: 'Kho' })
    expect(r.text).toContain('[HTTP_503]')
    noPiece(r.text)
  }
  api.reply(null)
})

test('callApi: phản hồi cắt ở 1 MB giữa khoá thì che phần đầu khoá ở cuối', async () => {
  const spec: ApiSpec = { ...KHO, baseUrl: `http://kho.thu.test:${api.port}/v1` }
  api.reply(() => ({ status: 200, body: `${'a'.repeat(1_000_000 - 10)}${KEY}` }))
  const r = await callApi({ spec, op: GET_STOCK, args: { sku: 'A1' }, secret: KEY, net: net(), label: 'Kho' })
  expect(r.text.endsWith(API_CUT_NOTE)).toBe(true)
  noPiece(r.text.slice(-200))
  api.reply(null)
})

test('callApi: khoá trong query bị API chép lại (thô, dạng form) thì bị che', async () => {
  const key = 'q key~1/2+3=4&5'
  const spec: ApiSpec = { ...KHO, baseUrl: `http://kho.thu.test:${api.port}/v1`, auth: { type: 'api_key', in: 'query', name: 'api_key' } }
  api.reply((c) => ({ status: 200, body: JSON.stringify({ got: c.query.api_key, raw: new URLSearchParams({ api_key: key }).toString() }) }))
  const r = await callApi({ spec, op: GET_STOCK, args: { sku: 'A1' }, secret: key, net: net(), label: 'Kho' })
  expect(api.calls.at(-1)!.query.api_key).toBe(key)
  expect(r.text).not.toContain('key~1')
  expect(r.text).not.toContain('key%7E1')
  expect(r.text).not.toContain('key+')
  expect(r.text).toContain('[đã che]')
  api.reply(null)
})

test('scrubSecrets: dạng percent chữ thường, dạng form, chuỗi JSON, base64; Basic che cả mật khẩu đứng riêng', () => {
  const k = 'a b~c/d"e'
  const text = [encodeURIComponent(k).toLowerCase(), new URLSearchParams({ x: k }).toString().slice(2), JSON.stringify(k), Buffer.from(k).toString('base64')].join(' | ')
  expect(scrubSecrets(text, [k])).not.toMatch(/b~c|b%7[eE]c|b\+c|YSBif/)
  const basic: ApiSpec = { ...KHO, auth: { type: 'basic' } }
  expect(apiSecrets(basic, 'lan:matkhau9')).toEqual(['lan:matkhau9', 'matkhau9'])
  expect(apiSecrets(basic, 'lan:ngan')).toEqual(['lan:ngan'])
  expect(scrubSecrets('pass=matkhau9', apiSecrets(basic, 'lan:matkhau9'))).toBe('pass=[đã che]')
})

test('401 chỉ từ origin gốc mới cần nối lại; 403 và 401 sau chuyển hướng sang origin khác chỉ báo lỗi quyền', async () => {
  const spec: ApiSpec = { ...KHO, baseUrl: `http://kho.thu.test:${api.port}/v1` }
  const go = () => callApi({ spec, op: GET_STOCK, args: { sku: 'A1' }, secret: 'k', net: net(), label: 'Kho' })
  api.reply(() => ({ status: 403, body: '{}' }))
  const r403 = await go()
  expect(r403).toMatchObject({ ok: false, sent: true })
  expect(r403.reauth).toBeUndefined()
  expect(r403.text).toContain('API từ chối quyền với thao tác này')
  api.reply((c) => (String(c.headers.host).startsWith('kho.') ? { status: 302, headers: { location: `http://khac.thu.test:${api.port}/x` }, body: '' } : { status: 401, body: '{}' }))
  const cross = await go()
  expect(cross.reauth).toBeUndefined()
  expect(cross.text).toContain('API từ chối quyền với thao tác này')
  api.reply(null)
})

test('buildRequest: tên header sai token, giá trị ngoài latin1, phương thức lạ thì BAD_PARAMS, không gửi', async () => {
  const spec: ApiSpec = { ...KHO, baseUrl: `http://kho.thu.test:${api.port}/v1` }
  const before = api.calls.length
  const bad = { ...GET_STOCK, bind: { ...GET_STOCK.bind!, header: ['X Bad'] } }
  expect(await callApi({ spec, op: bad, args: { sku: '1', 'X Bad': 'v' }, secret: 'k', net: net(), label: 'Kho' })).toMatchObject({ ok: false, sent: false, text: '[BAD_PARAMS] header X Bad không hợp lệ' })
  expect((await callApi({ spec, op: GET_STOCK, args: { sku: '1', 'X-Request-Id': 'tiếng Việt' }, secret: 'k', net: net(), label: 'Kho' })).text).toMatch(/^\[BAD_PARAMS\] giá trị header x-request-id/)
  expect((await callApi({ spec, op: GET_STOCK, args: { sku: '1' }, secret: 'khoá-ư', net: net(), label: 'Kho' })).text).toMatch(/^\[BAD_PARAMS\] giá trị header x-api-key/)
  expect((await callApi({ spec, op: { ...GET_STOCK, method: 'GE T' }, args: { sku: '1' }, secret: 'k', net: net(), label: 'Kho' })).sent).toBe(false)
  expect(api.calls.length).toBe(before)
})

test('loại đọc/ghi: runtime tính lại từ phương thức và loại GraphQL, lấy loại chặt hơn; loại GraphQL lạ bị từ chối', () => {
  expect(kindOf('openapi', { name: 'x', kind: 'read', method: 'POST' })).toBe('write')
  expect(kindOf('openapi', { name: 'x', kind: 'read', method: 'head' })).toBe('read')
  expect(kindOf('openapi', { name: 'x', kind: 'write', method: 'GET' })).toBe('write')
  expect(kindOf('graphql', { name: 'x', kind: 'read', graphql: { op: 'mutation' } })).toBe('write')
  expect(kindOf('graphql', { name: 'x', kind: 'read', graphql: { op: 'query' } })).toBe('read')
  expect(derivedKind({ graphql: { op: 'subscription' } })).toBe('write')
  expect(() => graphqlDocument({ ...RATE, graphql: { ...RATE.graphql!, op: 'subscription' as 'query' } })).toThrow('thao tác GraphQL không hợp lệ')
})
