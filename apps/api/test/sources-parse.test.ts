import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { INTROSPECTION_QUERY, parseIntrospection } from '../src/sources/graphql.ts'
import { parseOpenApi } from '../src/sources/openapi.ts'
import { snakeId } from '../src/sources/ops.ts'

const fx = (p: string) => readFileSync(join(import.meta.dirname, 'fixtures', p), 'utf8')
const ok = <T extends { kind: string }>(r: T) => { if (r.kind !== 'ok') throw new Error(JSON.stringify(r)); return r as Extract<T, { kind: 'ok' }> }

test('snakeId: camelCase, dấu, ký tự lạ thành snake_case ascii', () => {
  expect(snakeId('getStockBySku')).toBe('get_stock_by_sku')
  expect(snakeId('GET /stock/{sku}')).toBe('get_stock_sku')
  expect(snakeId('Tra tồn kho')).toBe('tra_ton_kho')
  expect(snakeId('123abc')).toBe('op_123abc')
  expect(snakeId('***')).toBe('operation')
})

test('OpenAPI 3.0: địa chỉ gốc có biến, khoá API header, đọc/ghi theo phương thức, $ref lồng và vòng, bỏ multipart, callback, $ref ngoài', () => {
  const r = ok(parseOpenApi(fx('openapi/kho-3.0.json')))
  expect(r.title).toBe('Kho hàng nội bộ')
  expect(r.spec.baseUrl).toBe('https://kho.anphat.test/v1')
  expect(r.spec.auth).toEqual({ type: 'api_key', in: 'header', name: 'X-Api-Key' })
  expect(r.spec.operations.map((o) => [o.id, o.kind, o.method, o.path])).toEqual([
    ['get_stock_by_sku', 'read', 'GET', '/stock/{sku}'], ['list_warehouses', 'read', 'GET', '/warehouses'],
    ['create_export', 'write', 'POST', '/exports'], ['cancel_export', 'write', 'DELETE', '/exports/{id}'],
  ])
  const get = r.spec.operations[0]!
  expect(get.name).toBe('Tra tồn kho theo mã')
  expect(get.bind).toEqual({ path: ['sku'], query: ['warehouse'], header: [], body: false })
  expect(get.params).toMatchObject({ type: 'object', required: ['sku'], properties: { sku: { type: 'string', description: 'Mã hàng' }, warehouse: { type: 'string' } } })
  expect(get.enabled).toBe(true)
  const post = r.spec.operations[2]!
  expect(post.bind).toEqual({ path: [], query: [], header: ['X-Request-Id'], body: true })
  const body = (post.params as { properties: { body: { properties: { lines: { items: { properties: Record<string, unknown> } } } } } }).properties.body
  expect(body.properties.lines.items.properties.sku).toEqual({ type: 'string' })
  expect(body.properties.lines.items.properties.parent).toEqual({})
  expect((post.params as { required: string[] }).required).toEqual(['body'])
  expect(r.spec.operations[3]!.bind!.path).toEqual(['id'])
  expect(r.skipped).toEqual([
    { name: 'Tải tệp đính kèm', reason: 'multipart / tải tệp lên chưa hỗ trợ' },
    { name: 'Đăng ký báo tồn', reason: 'callback chưa hỗ trợ' },
    { name: 'Cũ', reason: 'tham chiếu ra tệp khác chưa hỗ trợ' },
  ])
  expect(r.tags).toEqual([{ name: 'kho', count: 2 }, { name: 'phieu', count: 2 }])
})

test('OpenAPI 3.1 YAML: bearer, HEAD là đọc, PATCH là ghi, mô tả cắt 500 ký tự, webhook bỏ qua', () => {
  const r = ok(parseOpenApi(fx('openapi/fx-rate-3.1.yaml').replace('MO_TA_DAI', 'x'.repeat(800))))
  expect(r.spec.auth).toEqual({ type: 'bearer' })
  expect(r.spec.operations.map((o) => [o.id, o.kind])).toEqual([['get_rate', 'read'], ['head_rate', 'read'], ['update_alert', 'write']])
  expect(r.spec.operations[0]!.description.length).toBe(500)
  expect(r.skipped).toContainEqual({ name: 'Báo tỷ giá đổi', reason: 'webhook không phải thao tác gọi được' })
})

test('Swagger 2 tự chuyển: host + basePath, basic, tham số body, formData bỏ qua', () => {
  const r = ok(parseOpenApi(fx('openapi/pets-swagger-2.json')))
  expect(r.spec.baseUrl).toBe('https://pets.test/v2')
  expect(r.spec.auth).toEqual({ type: 'basic' })
  expect(r.spec.operations.map((o) => o.id)).toEqual(['list_pets', 'add_pet'])
  expect(r.spec.operations[0]!.params).toMatchObject({ properties: { limit: { type: 'integer' } } })
  expect(r.spec.operations[1]!.params).toMatchObject({ required: ['body'], properties: { body: { properties: { name: { type: 'string' } } } } })
  expect(r.skipped).toEqual([{ name: 'Tải ảnh', reason: 'multipart / tải tệp lên chưa hỗ trợ' }])
})

test('Không có servers: lấy origin của đường dẫn tệp mô tả; servers tương đối nối vào đường dẫn tệp', () => {
  const doc = JSON.parse(fx('openapi/kho-3.0.json')) as Record<string, unknown>
  delete doc.servers
  expect(ok(parseOpenApi(JSON.stringify(doc), { sourceUrl: 'https://kho.anphat.test/docs/openapi.json' })).spec.baseUrl).toBe('https://kho.anphat.test')
  doc.servers = [{ url: '/api/v3' }]
  expect(ok(parseOpenApi(JSON.stringify(doc), { sourceUrl: 'https://petstore3.test/api/v3/openapi.json' })).spec.baseUrl).toBe('https://petstore3.test/api/v3')
  delete doc.servers
  expect(parseOpenApi(JSON.stringify(doc))).toEqual({ kind: 'error', errors: ['Thiếu servers (địa chỉ gốc của API); dán đường dẫn tệp thay vì nội dung, hoặc thêm servers vào tệp'] })
})

test('Lỗi: YAML hỏng báo dòng, cột; không phải OpenAPI; tối đa 5 lỗi', () => {
  const y = parseOpenApi('openapi: 3.0.0\npaths: [\n')
  expect(y.kind).toBe('error')
  expect((y as { errors: string[] }).errors[0]).toMatch(/^YAML sai ở dòng \d+, cột \d+$/)
  expect(parseOpenApi('{"foo": 1}')).toEqual({ kind: 'error', errors: ['Không phải tệp OpenAPI 3.0, 3.1 hay Swagger 2.0 (thiếu trường "openapi" hoặc "swagger")'] })
  expect(parseOpenApi('{"openapi": "3.0.0", "servers": [{"url": "https://x.test"}]}')).toEqual({ kind: 'error', errors: ['Thiếu "paths"'] })
})

test('Quá 200 thao tác: báo tổng và nhóm tags; chọn nhóm thì chỉ lấy nhóm đó', () => {
  const paths: Record<string, unknown> = {}
  for (let i = 0; i < 250; i++) paths[`/muc/${i}`] = { get: { operationId: `muc${i}`, tags: [i % 2 ? 'kho' : 'ban-hang'] } }
  const text = JSON.stringify({ openapi: '3.0.0', info: { title: 'Lớn' }, servers: [{ url: 'https://lon.test' }], paths })
  expect(parseOpenApi(text)).toEqual({ kind: 'too_many', total: 250, tags: [{ name: 'ban-hang', count: 125 }, { name: 'kho', count: 125 }] })
  const r = ok(parseOpenApi(text, { tags: ['kho'] }))
  expect(r.spec.operations).toHaveLength(125)
  expect(r.spec.tagFilter).toEqual(['kho'])
})

test('GraphQL: query là đọc, mutation là ghi; đối số bắt buộc; chọn mặc định trường vô hướng sâu 2 tầng; select cho kiểu đối tượng', () => {
  const r = ok(parseIntrospection(JSON.parse(fx('graphql/introspection.json')), { endpoint: 'https://ty-gia.test/graphql', auth: { type: 'none' } }))
  expect(r.spec.baseUrl).toBe('https://ty-gia.test/graphql')
  expect(r.spec.operations.map((o) => [o.id, o.kind])).toEqual([['rate', 'read'], ['currencies', 'read'], ['now', 'read'], ['set_alert', 'write']])
  const rate = r.spec.operations[0]!
  expect(rate.graphql).toEqual({ op: 'query', field: 'rate', args: [{ name: 'code', type: 'String!' }], selection: 'code value updatedAt source { name url }' })
  expect(rate.params).toMatchObject({ type: 'object', required: ['code'], properties: { code: { type: 'string' }, select: { type: 'array', items: { type: 'string' } } } })
  expect(r.spec.operations[1]!.graphql!.selection).toBe('code name')
  expect(r.spec.operations[2]!.graphql!.selection).toBe('')
  expect((r.spec.operations[2]!.params as { properties: Record<string, unknown> }).properties.select).toBeUndefined()
  const alert = r.spec.operations[3]!
  expect(alert.graphql!.args).toEqual([{ name: 'code', type: 'String!' }, { name: 'above', type: 'Float!' }, { name: 'channels', type: '[Channel]' }])
  expect(alert.params).toMatchObject({ required: ['code', 'above'], properties: { above: { type: 'number' }, channels: { type: 'array', items: { type: 'string' } } } })
})

test('GraphQL: phản hồi introspection có lỗi hay sai khuôn thì báo lỗi', () => {
  expect(parseIntrospection({ errors: [{ message: 'introspection disabled' }] }, { endpoint: 'https://x.test', auth: { type: 'none' } })).toEqual({ kind: 'error', errors: ['Endpoint trả lỗi introspection: introspection disabled'] })
  expect(parseIntrospection({ data: {} }, { endpoint: 'https://x.test', auth: { type: 'none' } })).toEqual({ kind: 'error', errors: ['Phản hồi introspection không có __schema'] })
})

test('GraphQL: câu introspection sâu tối đa 7 tầng (endpoint giới hạn độ sâu vẫn nhận); kiểu bị cắt thì bỏ qua thao tác, không vỡ', () => {
  // Độ sâu của câu = độ sâu ngoặc lớn nhất sau khi thay fragment vào chỗ dùng.
  const frags = Object.fromEntries([...INTROSPECTION_QUERY.matchAll(/fragment (\w+) on __Type (\{.*\})/g)].map((m) => [m[1]!, m[2]!]))
  let q = INTROSPECTION_QUERY.split('\nfragment')[0]!
  for (const [n, body] of Object.entries(frags)) q = q.replaceAll(`{ ...${n} }`, body)
  let d = 0, max = 0
  for (const c of q) { if (c === '{') max = Math.max(max, ++d); else if (c === '}') d-- }
  expect(max - 1).toBeLessThanOrEqual(7) // trừ ngoặc của chính query
  const named = (name: string) => ({ kind: 'SCALAR', name })
  const body = { data: { __schema: { queryType: { name: 'Query' }, mutationType: null, types: [
    { kind: 'OBJECT', name: 'Query', fields: [
      { name: 'ok', args: [{ name: 'id', type: { kind: 'NON_NULL', name: null, ofType: named('ID') } }], type: named('String') },
      { name: 'deep', args: [{ name: 'ids', type: { kind: 'NON_NULL', name: null, ofType: { kind: 'LIST', name: null, ofType: { kind: 'NON_NULL', name: null } } } }], type: named('String') },
    ] },
  ] } } }
  const r = ok(parseIntrospection(body, { endpoint: 'https://x.test/graphql', auth: { type: 'none' } }))
  expect(r.spec.operations.map((o) => o.id)).toEqual(['ok'])
  expect(r.skipped).toEqual([{ name: 'deep', reason: 'Kiểu đối số lồng quá sâu, chưa đọc được' }])
})
