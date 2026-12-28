// NC19: giải biến trong config của bước.
import { randomBytes } from 'node:crypto'
import { expect, test } from 'vitest'
import { linkToken, readLinkToken } from '@aris/db'
import type { Step } from '@aris/contracts/workflows'
import { getPath, resolveConfig, VarMissing } from '../src/workflows/vars.ts'
import { holds } from '../src/workflows/steps/logic.ts'

const mk = (kind: Step['kind'], config: unknown): Step => ({ id: 's_bbbbbbb1', kind, name: 'Gửi tin', config, pos: { x: 0, y: 0 } })
const scope = (o: Record<string, unknown>, runVars: Record<string, string> = {}) => ({ outputs: new Map(Object.entries(o)), runVars })

test('send.message member: {{s_a.text}} lấy từ đầu ra bước trước', () => {
  const c = resolveConfig(mk('send.message', { to: 'member', userIds: ['u1'], text: 'Chào: {{s_aaaaaaa1.text}}!' }), scope({ s_aaaaaaa1: { text: 'Giá bao nhiêu?' } }))
  expect(c).toMatchObject({ to: 'member', text: 'Chào: Giá bao nhiêu?!' })
})

test('đối tượng/mảng thành JSON, số và bool thành chuỗi', () => {
  const o = { s_aaaaaaa1: { obj: { a: 1 }, list: [1, 2], n: 5, ok: false } }
  const c = resolveConfig(mk('send.message', { to: 'member', userIds: ['u1'], text: '{{s_aaaaaaa1.obj}}|{{s_aaaaaaa1.list}}|{{s_aaaaaaa1.n}}|{{s_aaaaaaa1.ok}}' }), scope(o)) as { text: string }
  expect(c.text).toBe('{"a":1}|[1,2]|5|false')
})

test('thiếu biến (không có bước, không có khoá, null) ném VarMissing', () => {
  const step = mk('send.message', { to: 'member', userIds: ['u1'], text: '{{s_aaaaaaa1.text}}' })
  expect(() => resolveConfig(step, scope({}))).toThrow(VarMissing)
  expect(() => resolveConfig(step, scope({ s_aaaaaaa1: {} }))).toThrow(VarMissing)
  expect(() => resolveConfig(step, scope({ s_aaaaaaa1: { text: null } }))).toThrow(VarMissing)
  try { resolveConfig(step, scope({})) } catch (e) { expect((e as VarMissing).ref).toBe('{{s_aaaaaaa1.text}}') }
})

test('{{run.id}} và {{run.resume_link}} lấy từ runVars; biến run lạ là thiếu', () => {
  const rv = { id: 'r-1', resume_link: 'https://x.vn/w/resume/abc' }
  const c = resolveConfig(mk('send.message', { to: 'reply', text: 'Mã {{run.id}}: {{run.resume_link}}' }), scope({}, rv)) as { text: string }
  expect(c.text).toBe('Mã r-1: https://x.vn/w/resume/abc')
  expect(() => resolveConfig(mk('send.message', { to: 'reply', text: '{{run.khong_co}}' }), scope({}, rv))).toThrow(VarMissing)
})

test('config không có biến vẫn được parse theo schema (áp mặc định)', () => {
  const c = resolveConfig(mk('wait.link', {}), scope({})) as { hours: number }
  expect(c.hours).toBe(72)
})

test('getPath đi qua mảng và đối tượng, không đọc thuộc tính kế thừa', () => {
  const v = { items: [{ ten: 'Bàn' }, { ten: 'Ghế' }] }
  expect(getPath(v, ['items', '0', 'ten'])).toBe('Bàn')
  expect(getPath(v, ['items', '1', 'ten'])).toBe('Ghế')
  expect(getPath(v, ['items', '5', 'ten'])).toBeUndefined()
  expect(getPath(v, ['items', 'length'])).toBeUndefined()
  expect(getPath(v, ['constructor'])).toBeUndefined()
  expect(getPath('chuỗi', ['a'])).toBeUndefined()
  expect(getPath(v, [])).toBe(v)
})

test('linkToken/readLinkToken khứ hồi; sửa 1 ký tự hoặc khoá khác thì null', () => {
  const secret = randomBytes(32)
  const t = linkToken('run-123', secret)
  expect(t).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
  expect(readLinkToken(t, secret)).toBe('run-123')
  const i = t.length - 3
  const bad = t.slice(0, i) + (t[i] === 'A' ? 'B' : 'A') + t.slice(i + 1)
  expect(readLinkToken(bad, secret)).toBeNull()
  expect(readLinkToken(`${Buffer.from('run-999').toString('base64url')}.${t.split('.')[1]}`, secret)).toBeNull()
  expect(readLinkToken(t, randomBytes(32))).toBeNull()
  expect(readLinkToken('', secret)).toBeNull()
  expect(readLinkToken('abc', secret)).toBeNull()
  expect(readLinkToken('a.b.c', secret)).toBeNull()
})

test('I3: thay biến một lượt, giá trị chứa {{...}} giữ nguyên chữ, biến sau không bị nuốt', () => {
  const o = { s_aaaaaaa1: { a: '{{s_aaaaaaa2.b}}', c: 'X' }, s_aaaaaaa2: { b: 'LỘ' } }
  const c = resolveConfig(mk('send.message', { to: 'reply', text: '{{s_aaaaaaa1.a}} / {{s_aaaaaaa2.b}} / {{s_aaaaaaa1.c}} / {{s_aaaaaaa2.b}}' }), scope(o)) as { text: string }
  expect(c.text).toBe('{{s_aaaaaaa2.b}} / LỘ / X / LỘ')
  // cùng một chữ biến xuất hiện trong giá trị của biến trước và ở chỗ sau
  const d = resolveConfig(mk('send.message', { to: 'reply', text: '{{s_aaaaaaa1.a}}{{s_aaaaaaa1.a}}' }), scope(o)) as { text: string }
  expect(d.text).toBe('{{s_aaaaaaa2.b}}{{s_aaaaaaa2.b}}')
})

const cond = (left: string, op: 'gt' | 'lt', right: string) => holds({ left, op, right })
test('I5: ép số kiểu vi chỉ bỏ "." khi đúng dạng phân nghìn; "." hoặc "," còn lại là thập phân', () => {
  expect(cond('1.234', 'gt', '1000')).toBe(true) // 1234
  expect(cond('1.234.567', 'gt', '1234566')).toBe(true)
  expect(cond('1.234,5', 'gt', '1234')).toBe(true)
  expect(cond('-1.000', 'lt', '0')).toBe(true)
  expect(cond('3.14', 'lt', '4')).toBe(true) // thập phân, không phải 314
  expect(cond('3.14', 'gt', '3')).toBe(true)
  expect(cond('12.5', 'gt', '12')).toBe(true)
  expect(cond('1.2345', 'lt', '2')).toBe(true) // không đủ 3 chữ số sau dấu: thập phân
  expect(cond('1,5', 'lt', '2')).toBe(true)
  expect(cond('1.234', 'lt', '2')).toBe(false)
  expect(cond('0x10', 'gt', '1')).toBe(false)
  expect(cond('1e5', 'gt', '1')).toBe(false)
  expect(cond('Infinity', 'gt', '1')).toBe(false)
  expect(cond('abc', 'lt', '1')).toBe(false)
  expect(cond('', 'lt', '1')).toBe(false)
  expect(cond('1.2.3', 'gt', '0')).toBe(false)
})

test('M2: gốc link công khai theo appOrigin rồi baseUrl, bỏ dấu gạch cuối, thiếu cả hai thì rỗng (khớp API)', async () => {
  const { publicOriginOf } = await import('../src/workflows/engine.ts')
  expect(publicOriginOf({ appOrigin: 'https://app.aris.vn/', baseUrl: 'https://aris.vn' })).toBe('https://app.aris.vn')
  expect(publicOriginOf({ baseUrl: 'https://aris.vn//' })).toBe('https://aris.vn')
  expect(publicOriginOf({})).toBe('')
})

test('data.transform: resolveConfig giữ nguyên {{...}} (giá trị biến chứa dấu nháy không phá công thức)', () => {
  const formula = '{{s_aaaaaaa1.x}} & "a"'
  const c = resolveConfig(mk('data.transform', { fields: [{ key: 'a', name: 'A', formula }] }), scope({ s_aaaaaaa1: { x: '" & X' } })) as { fields: Array<{ formula: string }> }
  expect(c.fields[0]!.formula).toBe(formula)
})

test('NC25 flow.each: ô danh sách và ô nhập giữ nguyên mẫu ({{item.…}} giải riêng từng phần tử); biến của cha ở ô danh sách thiếu thì VarMissing', () => {
  const cfg = { list: '{{s_aaaaaaa1.rows}}', workflowId: 'w1', inputs: { ten: '{{item.ten}}', ma: 'KH-{{s_aaaaaaa1.ma}}' } }
  const c = resolveConfig(mk('flow.each', cfg), scope({ s_aaaaaaa1: { rows: [{ ten: 'A' }], ma: 1 } }))
  expect(c).toEqual({ ...cfg, parallel: 1, onError: 'continue', maxItems: 100 })
  expect(() => resolveConfig(mk('flow.each', cfg), scope({}))).toThrow(VarMissing)
})
