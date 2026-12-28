// NC19 Task 17: trang biểu mẫu công khai /f/<mã> và link tiếp tục /w/resume/<token>.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Graph } from '@aris/contracts/workflows'
import { archiveWorkflow, rotateFormCode, insertRun, insertStepRun, linkToken, newWrappedSpaceKey, parkStepRun, publishWorkflowVersion, readLinkToken, saveWorkflowDraft, schema, setEnabled, createWorkflow, getWorkflow, workflowLinkSecret } from '@aris/db'
import { workflowPublicRoutes } from '../src/workflows/public.ts'
import { httpRuntimeClient, RuntimeError, WORKFLOW_CALL_TIMEOUT_MS } from '../src/runtime-client.ts'
import { startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
const calls: Array<{ op: string; body: any }> = []
let reply: (op: string, body: any) => Promise<unknown> = async () => ({ ok: true })
let ipN = 0
const newIp = () => `10.1.${Math.floor(++ipN / 250)}.${ipN % 250}`
const secret = () => workflowLinkSecret(api.deps.env.masterKey)

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const FIELDS = [
  { key: 'ten', label: 'Họ tên', type: 'text', required: true },
  { key: 'email', label: 'Email', type: 'email', required: true },
  { key: 'tuoi', label: 'Tuổi', type: 'number', required: false },
  { key: 'loai', label: 'Gói quan tâm', type: 'choice', choices: ['Cơ bản', 'Nâng cao'], required: true },
  { key: 'ghichu', label: 'Ghi chú', type: 'long', required: false },
]
const formGraph = (o: { title?: string; intro?: string; fields?: unknown[]; thanks?: string } = {}): Graph => ({
  steps: [S('s_form0001', 'trigger.form', 'Biểu mẫu', { title: o.title ?? 'Đăng ký tư vấn', intro: o.intro ?? 'Điền thông tin để được gọi lại.', fields: o.fields ?? FIELDS, thanks: o.thanks ?? 'Đã nhận, cảm ơn anh/chị.' }),
    S('s_send0001', 'send.message', 'Báo', { to: 'member', userIds: ['u1'], text: 'Có người đăng ký' })],
  edges: [{ from: 's_form0001', port: 'next', to: 's_send0001' }],
}) as Graph

async function seedForm(o: Parameters<typeof formGraph>[0] = {}, on = true) {
  const db = api.deps.systemDb, master = api.deps.env.masterKey
  const w = await db.transaction((tx) => createWorkflow(tx, { orgId: 'o1', spaceId: 's1', userId: 'u1', name: 'Biểu mẫu' }))
  const cur = await db.transaction((tx) => getWorkflow(tx, w.id))
  await db.transaction((tx) => saveWorkflowDraft(tx, { id: w.id, graph: formGraph(o), revision: cur.draftRevision }))
  await db.transaction((tx) => publishWorkflowVersion(tx, master, { id: w.id, userId: 'u1', note: null }))
  const r = await db.transaction((tx) => setEnabled(tx, master, { id: w.id, on, userId: 'u1', now: new Date() }))
  return { id: w.id, code: r.formCode! }
}
const form = (v: Record<string, string>) => new URLSearchParams(Object.entries(v).map(([k, x]) => [k.startsWith('website') ? k : `f_${k}`, x])).toString()
const withId = (body: string) => (body.includes('submitId=') || !body.startsWith('f_') ? body : `${body}&submitId=${randomUUID()}`)
const post = (code: string, body: string, headers: Record<string, string> = {}, c: TestApi = api) => c.request(`/f/${code}`, {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': newIp(), ...headers }, body: withId(body),
})
const GOOD = { ten: 'Lan Anh', email: 'lan@anphat.vn', tuoi: '30', loai: 'Cơ bản', ghichu: 'Gọi buổi sáng' }

/** Lần chạy đang chờ link (bước wait.link) cho test link tiếp tục. */
async function seedWaitingLink() {
  const db = api.deps.systemDb, master = api.deps.env.masterKey
  const g: Graph = { steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }), S('s_link0001', 'wait.link', 'Chờ bấm', { hours: 24 })], edges: [{ from: 's_trig0001', port: 'next', to: 's_link0001' }] } as Graph
  const w = await db.transaction((tx) => createWorkflow(tx, { orgId: 'o1', spaceId: 's1', userId: 'u1', name: 'Link', graph: g }))
  return db.transaction(async (tx) => {
    const wf = await getWorkflow(tx, w.id)
    const run = await insertRun(tx, master, { workflow: wf, versionId: null, graphSnapshot: g, mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', status: 'running' })
    const step = await insertStepRun(tx, master, { run, stepId: 's_link0001', input: {} })
    await parkStepRun(tx, master, { stepRun: step, reason: 'link', dueAt: new Date(Date.now() + 3600_000) })
    return { runId: run.id, stepRunId: step.id, token: linkToken(run.id, secret()) }
  })
}
const tiep = (token: string, init?: RequestInit, q = '') => api.request(`/w/resume/${token}${q}`, { headers: { 'x-forwarded-for': newIp() }, ...init })
const resumePost = (token: string, body: string, q = '', headers: Record<string, string> = {}) => tiep(token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body }, q)

beforeAll(async () => {
  api = await startTestApi()
  const db = api.deps.systemDb
  await db.insert(schema.user).values({ id: 'u1', name: 'Lan', email: 'lan@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(api.deps.env.masterKey, 's1') })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  api.deps.runtime.workflows = async (op, body) => { calls.push({ op, body }); return reply(op, body) }
})
afterAll(async () => { vi.restoreAllMocks(); await api?.close() })
const reset = () => { calls.length = 0; reply = async () => ({ ok: true, runId: 'r1', status: 'running' }) }

describe('GET /f/:code', () => {
  it('trả form có các trường, ô bẫy, CSP và header chung', async () => {
    reset()
    const { code } = await seedForm()
    const r = await api.request(`/f/${code}`)
    expect(r.status).toBe(200)
    const h = await r.text()
    expect(h).toContain('Đăng ký tư vấn'); expect(h).toContain('Điền thông tin để được gọi lại.')
    for (const f of FIELDS) expect(h).toContain(f.label)
    expect(h).toContain('<select'); expect(h).toContain('<textarea'); expect(h).toContain('type="email"'); expect(h).toContain('inputmode="decimal"')
    expect(h).toContain('Cơ bản'); expect(h).toContain('Gửi')
    expect(h).toMatch(/name="website"[^>]*tabindex="-1"[^>]*autocomplete="off"|tabindex="-1"[^>]*name="website"/)
    expect(h).toContain('left:-9999px')
    // Mã gửi (submitId) không được trình duyệt tự điền lại từ lần trước: mỗi lần mở trang là một mã mới.
    expect(h).toMatch(/<input type="hidden" name="submitId" value="[0-9a-f-]{36}" autocomplete="off">/)
    expect(h).toContain('method="post"')
    expect(r.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
    expect(r.headers.get('cache-control')).toBe('no-store'); expect(r.headers.get('referrer-policy')).toBe('no-referrer'); expect(r.headers.get('x-content-type-options')).toBe('nosniff')
    expect(calls).toHaveLength(0)
  })
  it('mã sai định dạng, không có, hay workflow tắt → 404 "Biểu mẫu đã đóng"', async () => {
    for (const c of ['abc', 'a'.repeat(23), `${'a'.repeat(21)}!`, 'A'.repeat(22)]) {
      const r = await api.request(`/f/${c}`)
      expect(r.status).toBe(404); expect(await r.text()).toContain('Biểu mẫu đã đóng')
    }
    const off = await seedForm({}, false)
    expect((await api.request(`/f/${off.code}`)).status).toBe(404)
  })
  it('escape mọi giá trị do người soạn đặt (tiêu đề, giới thiệu, nhãn, lựa chọn)', async () => {
    const evil = '<img src=x onerror=alert(1)>'
    const { code } = await seedForm({ title: `T ${evil}`, intro: `I ${evil}`, fields: [{ key: 'a', label: `L ${evil}`, type: 'choice', choices: [`C ${evil}`], required: true }] })
    const h = await (await api.request(`/f/${code}`)).text()
    expect(h).not.toContain('<img'); expect(h).toContain('&lt;img src=x')
  })
})

describe('POST /f/:code', () => {
  it('đúng → gọi start với đầu vào đúng kiểu, tainted, trả trang cảm ơn', async () => {
    reset()
    const { id, code } = await seedForm({ thanks: 'Cảm ơn <b>nhé</b>' })
    const r = await post(code, form(GOOD))
    expect(r.status).toBe(200)
    const h = await r.text()
    expect(h).toContain('Cảm ơn &lt;b&gt;nhé&lt;/b&gt;')
    // Tiêu đề trang cảm ơn là "Đã gửi" (không xưng hô), lời cảm ơn nằm ở nội dung.
    expect(h).toContain('<title>Đã gửi</title>')
    expect(h).toContain('>Đã gửi</h1>')
    expect(calls).toEqual([{ op: 'start', body: { workflowId: id, mode: 'real', trigger: 'form', runAs: 'u1', tainted: true, dedupeKey: expect.stringMatching(/^[0-9a-f]{64}$/), input: { ten: 'Lan Anh', email: 'lan@anphat.vn', tuoi: 30, loai: 'Cơ bản', ghichu: 'Gọi buổi sáng' } } }])
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(r.headers.get('content-security-policy')).toContain("default-src 'none'")
  })
  it('trường tuỳ chọn để trống: chuỗi rỗng (cả số), dùng được trong biến', async () => {
    reset()
    const { code } = await seedForm()
    expect((await post(code, form({ ...GOOD, tuoi: '', ghichu: '' }))).status).toBe(200)
    expect(calls[0]!.body.input).toMatchObject({ tuoi: '', ghichu: '' })
  })
  it('thiếu trường bắt buộc → 400, form kèm lời lỗi, giữ giá trị, không chạy', async () => {
    reset()
    const { code } = await seedForm()
    const r = await post(code, form({ ...GOOD, ten: '', ghichu: 'Giữ lại <ghi chú> này' }))
    expect(r.status).toBe(400)
    const h = await r.text()
    expect(h).toContain('role="alert"'); expect(h).toContain('Họ tên'); expect(h).toContain('lan@anphat.vn')
    expect(h).toContain('Giữ lại &lt;ghi chú&gt; này'); expect(h).not.toContain('<ghi chú>')
    expect(calls).toHaveLength(0)
  })
  it('email sai, số sai, lựa chọn lạ, giá trị quá dài → lỗi', async () => {
    reset()
    const { code } = await seedForm()
    for (const bad of [{ email: 'khong-phai-email' }, { tuoi: 'abc' }, { loai: 'Gói lạ' }, { ten: 'x'.repeat(501) }, { ghichu: 'y'.repeat(5001) }]) {
      const r = await post(code, form({ ...GOOD, ...bad }))
      expect(r.status).toBe(400)
      expect(await r.text()).toContain('role="alert"')
    }
    expect(calls).toHaveLength(0)
  })
  it('ô bẫy có giá trị → 200 cảm ơn, không gọi runtime', async () => {
    reset()
    const { code } = await seedForm()
    const r = await post(code, `${form(GOOD)}&website=http%3A%2F%2Fspam`)
    expect(r.status).toBe(200); const t = await r.text(); expect(t).toContain('Đã nhận, cảm ơn'); expect(t).toContain('<title>Đã gửi</title>')
    expect(calls).toHaveLength(0)
  })
  it('lần thứ 11 trong một phút cùng IP → 429; IP khác vẫn gửi được', async () => {
    reset()
    const { code } = await seedForm()
    const ip = { 'x-forwarded-for': '203.0.113.7' }
    for (let i = 0; i < 10; i++) expect((await post(code, form(GOOD), ip)).status).toBe(200)
    const r = await post(code, form(GOOD), ip)
    expect(r.status).toBe(429); expect(await r.text()).toContain('Thử lại sau')
    expect(calls).toHaveLength(10)
    expect((await post(code, form(GOOD), { 'x-forwarded-for': '203.0.113.8' })).status).toBe(200)
  })
  it('IP lấy theo luật sẵn có: phần tử phải nhất của X-Forwarded-For, phần trái giả không lách được', async () => {
    reset()
    const { code } = await seedForm()
    for (let i = 0; i < 10; i++) expect((await post(code, form(GOOD), { 'x-forwarded-for': `1.1.1.${i}, 198.51.100.9` })).status).toBe(200)
    expect((await post(code, form(GOOD), { 'x-forwarded-for': '9.9.9.9, 198.51.100.9' })).status).toBe(429)
  })
  it('workflow tắt → 404, không chạy', async () => {
    reset()
    const { id, code } = await seedForm()
    expect((await post(code, form(GOOD))).status).toBe(200)
    await api.deps.systemDb.transaction((tx) => setEnabled(tx, api.deps.env.masterKey, { id, on: false, userId: 'u1', now: new Date() }))
    calls.length = 0
    const r = await post(code, form(GOOD))
    expect(r.status).toBe(404); expect(calls).toHaveLength(0)
  })
  it('start trả LIMIT → trang 429 lịch sự; INVALID → 404; lỗi khác → 503 giữ giá trị', async () => {
    const { code } = await seedForm()
    reply = async () => { throw new RuntimeError('LIMIT', 'Quy trình đã chạy 200 lần', 400) }
    let r = await post(code, form(GOOD))
    expect(r.status).toBe(429)
    const h429 = await r.text()
    expect(h429).toContain('quá nhiều'); expect(h429).toContain('lan@anphat.vn'); expect(h429).toMatch(/name="submitId" value="[0-9a-f-]{36}"/)
    reply = async () => { throw new RuntimeError('INVALID', 'Quy trình đang tắt', 400) }
    r = await post(code, form(GOOD)); expect(r.status).toBe(404)
    reply = async () => { throw new Error('ECONNREFUSED') }
    r = await post(code, form(GOOD))
    expect(r.status).toBe(503)
    const h = await r.text()
    expect(h).toContain('lan@anphat.vn'); expect(h).not.toContain('ECONNREFUSED')
  })
  it('client gọi workflows của runtime có hạn chờ (timeoutMs) theo WORKFLOW_CALL_TIMEOUT_MS', async () => {
    const seen: number[] = []
    const orig = AbortSignal.timeout.bind(AbortSignal)
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => { seen.push(ms); return orig(ms) })
    await httpRuntimeClient('http://127.0.0.1:1', 'x').workflows('start', {}).catch(() => {})
    spy.mockRestore()
    expect(seen).toEqual([WORKFLOW_CALL_TIMEOUT_MS])
    expect(WORKFLOW_CALL_TIMEOUT_MS).toBeGreaterThanOrEqual(5_000); expect(WORKFLOW_CALL_TIMEOUT_MS).toBeLessThanOrEqual(60_000)
  })
  it('chống chạy đôi: GET sinh submitId, form dựng lại giữ nguyên submitId; thiếu hay sai → form mới với submitId mới, không chạy', async () => {
    reset()
    const { code } = await seedForm()
    const id1 = /name="submitId" value="([^"]+)"/.exec(await (await api.request(`/f/${code}`)).text())![1]!
    const id2 = /name="submitId" value="([^"]+)"/.exec(await (await api.request(`/f/${code}`)).text())![1]!
    expect(id1).toMatch(/^[0-9a-f-]{36}$/); expect(id2).not.toBe(id1)
    const bad = await post(code, form({ ...GOOD, ten: '' }) + `&submitId=${id1}`)
    expect(bad.status).toBe(400); expect(await bad.text()).toContain(`name="submitId" value="${id1}"`)
    for (const b of [form(GOOD) + '&submitId=khong-phai-uuid', form(GOOD) + '&submitId=']) {
      const r = await post(code, b)
      expect(r.status).toBe(400)
      const h = await r.text()
      expect(h).toContain('hết hiệu lực'); expect(h).toContain('lan@anphat.vn'); expect(h).toMatch(/name="submitId" value="[0-9a-f-]{36}"/)
    }
    expect((await post(code, form(GOOD) + `&submitId=${id1}&submitId=${id2}`)).status).toBe(400)
    expect(calls).toHaveLength(0)
    expect((await post(code, form(GOOD) + `&submitId=${id1}`)).status).toBe(200)
    // khoá = sha256(submitId + '\n' + JSON input): cùng submitId khác nội dung thì khoá khác
    expect(calls[0]!.body.dedupeKey).toBe(createHash('sha256').update(`${id1}\n${JSON.stringify(calls[0]!.body.input)}`).digest('hex'))
    expect(await (await post(code, form({ ...GOOD, ten: '' }) + `&submitId=${id1}`)).text()).toContain('autocomplete="off"')
  })
  it('lỗi không rõ kết quả: trang nói chưa rõ đã nhận chưa, form kèm cùng submitId để gửi lại', async () => {
    const { code } = await seedForm()
    const id = randomUUID()
    reply = async () => { throw new DOMException('hết hạn', 'TimeoutError') }
    const r = await post(code, form(GOOD) + `&submitId=${id}`)
    expect(r.status).toBe(503)
    const h = await r.text()
    expect(h).toContain('Chưa rõ biểu mẫu đã được nhận chưa'); expect(h).toContain(`name="submitId" value="${id}"`); expect(h).toContain('lan@anphat.vn')
    for (const code2 of ['FORBIDDEN', 'CONFLICT', 'INTERNAL']) {
      reply = async () => { throw new RuntimeError(code2, 'x', 500) }
      expect((await post(code, form(GOOD))).status).toBe(503)
    }
  })
  it('app.onError: lỗi bất ngờ trả trang chung có COMMON và CSP', async () => {
    const { code } = await seedForm()
    const spy = vi.spyOn(api.deps.systemDb, 'select').mockImplementation(() => { throw new TypeError('lỗi chứa lan@anphat.vn') })
    const r = await api.request(`/f/${code}`)
    spy.mockRestore()
    expect(r.status).toBe(503)
    expect(r.headers.get('content-security-policy')).toContain("default-src 'none'"); expect(r.headers.get('cache-control')).toBe('no-store')
    expect(await r.text()).not.toContain('anphat')
  })
  it('sai Content-Type → 415; tham số lặp → 400; thân quá 256 KB → 413; mã lạ → 404', async () => {
    reset()
    const { code } = await seedForm()
    expect((await post(code, JSON.stringify(GOOD), { 'content-type': 'application/json' })).status).toBe(415)
    expect((await post(code, `${form(GOOD)}&f_ten=Khac`)).status).toBe(400)
    expect((await post(code, `${form(GOOD)}&f_ghichu2=${'z'.repeat(270_000)}`)).status).toBe(413)
    expect((await post('a'.repeat(22), form(GOOD))).status).toBe(404)
    expect(calls).toHaveLength(0)
    // chữ có dấu phồng ~9 lần khi urlencode: 5000 ký tự có dấu vẫn nằm trong thân cho phép
    expect((await post(code, form({ ...GOOD, ghichu: 'ệ'.repeat(5000) }))).status).toBe(200)
  })
  it('gửi song song vượt hạn IP: chỉ đúng 10 lần tới runtime', async () => {
    reset()
    const { code } = await seedForm()
    const ip = { 'x-forwarded-for': '203.0.113.50' }
    const rs = await Promise.all(Array.from({ length: 25 }, () => post(code, form(GOOD), ip)))
    expect(rs.filter((r) => r.status === 200)).toHaveLength(10)
    expect(rs.filter((r) => r.status === 429)).toHaveLength(15)
    expect(calls).toHaveLength(10)
  })
  it('không ghi giá trị biểu mẫu hay token ra log', async () => {
    reset()
    const { code } = await seedForm()
    const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')]
    spies.forEach((s) => s.mockClear())
    reply = async () => { throw new Error('boom') }
    await post(code, form(GOOD))
    const seen = JSON.stringify(spies.flatMap((s) => s.mock.calls))
    spies.forEach((s) => s.mockClear())
    expect(seen).not.toContain('lan@anphat.vn'); expect(seen).not.toContain(code)
  })
})

describe('/w/resume/:token', () => {
  it('token sai → 404 "Liên kết này hiện không dùng được" (GET và POST)', async () => {
    reset()
    for (const t of ['abc', 'a.b', `${'x'.repeat(400)}`]) {
      const g = await tiep(t)
      expect(g.status).toBe(404); expect(await g.text()).toContain('Liên kết này hiện không dùng được')
      expect((await resumePost(t, `stepRunId=${randomUUID()}`)).status).toBe(404)
    }
    const other = linkToken(randomUUID(), randomBytes(32))
    expect((await tiep(other)).status).toBe(404)
    expect(calls).toHaveLength(0)
  })
  it('token đúng nhưng không có bước chờ link → trang không dùng được', async () => {
    reset()
    const r = await tiep(linkToken(randomUUID(), secret()))
    expect(r.status).toBe(404); expect(await r.text()).toContain('Liên kết này hiện không dùng được')
  })
  it('GET đúng → trang xác nhận có trường ẩn stepRunId, giữ query (đã escape), header chung', async () => {
    reset()
    const s = await seedWaitingLink()
    const r = await tiep(s.token, undefined, `?ketqua=dong+y&ghi=${encodeURIComponent('"><script>x</script>')}`)
    expect(r.status).toBe(200)
    const h = await r.text()
    expect(h).toContain('Xác nhận tiếp tục'); expect(h).toContain('method="post"')
    expect(h).toContain(`name="stepRunId" value="${s.stepRunId}"`)
    expect(h).toContain('name="ketqua" value="dong y"')
    expect(h).not.toContain('<script>'); expect(h).toContain('&quot;&gt;&lt;script&gt;')
    expect(h).toContain(`action="/w/resume/${s.token}"`)
    expect(r.headers.get('referrer-policy')).toBe('no-referrer'); expect(r.headers.get('cache-control')).toBe('no-store')
    expect(r.headers.get('content-security-policy')).toContain("form-action 'self'")
    expect(calls).toHaveLength(0)
  })
  it('đường cũ /w/tiep/<token> cho cùng kết quả với /w/resume/<token>', async () => {
    reset()
    const s = await seedWaitingLink()
    const old = (path: string, init?: RequestInit) => api.request(path, { headers: { 'x-forwarded-for': newIp() }, ...init })
    const [a, b] = [await old(`/w/tiep/${s.token}?k=v`), await tiep(s.token, undefined, '?k=v')]
    expect(a.status).toBe(200); expect(await a.text()).toBe(await b.text())
    expect((await old('/w/tiep/abc', { method: 'POST' })).status).toBe(404)
  })
  it('query tên stepRunId bị bỏ, tham số lặp hay query quá lớn → không dùng được', async () => {
    const s = await seedWaitingLink()
    const h = await (await tiep(s.token, undefined, `?stepRunId=${randomUUID()}&a=1`)).text()
    expect(h.match(/name="stepRunId"/g)).toHaveLength(1); expect(h).toContain(`value="${s.stepRunId}"`)
    expect((await tiep(s.token, undefined, '?a=1&a=2')).status).toBe(400)
    expect((await tiep(s.token, undefined, `?a=${'b'.repeat(9000)}`)).status).toBe(413)
  })
  it('POST → gọi link với {runId, stepRunId, data} (query gộp form); ok → "Đã tiếp tục"', async () => {
    reset()
    const s = await seedWaitingLink()
    reply = async () => ({ ok: true })
    const r = await resumePost(s.token, new URLSearchParams({ stepRunId: s.stepRunId, ketqua: 'dong y' }).toString(), '?nguon=email')
    expect(r.status).toBe(200); expect(await r.text()).toContain('Đã tiếp tục')
    expect(calls).toEqual([{ op: 'link', body: { runId: s.runId, stepRunId: s.stepRunId, data: { nguon: 'email', ketqua: 'dong y' } } }])
    expect(r.headers.get('cache-control')).toBe('no-store')
  })
  it('POST: dữ liệu ≤ 8 KB JSON không bị chặn oan dù urlencode phồng; ký tự điều khiển bị bỏ', async () => {
    reset()
    const s = await seedWaitingLink()
    const text = 'ệ'.repeat(2600) // ~7.8 KB JSON, ~23 KB urlencode
    expect((await resumePost(s.token, new URLSearchParams({ stepRunId: s.stepRunId, ghi: text, x: 'a\u0000b\u0007c' }).toString())).status).toBe(200)
    expect(calls[0]!.body.data).toEqual({ ghi: text, x: 'abc' })
  })
  it('POST ok:false (bước đã qua, bấm đôi) → trang không dùng được', async () => {
    reset()
    const s = await seedWaitingLink()
    reply = async () => ({ ok: false })
    const r = await resumePost(s.token, `stepRunId=${s.stepRunId}`)
    expect(r.status).toBe(404); expect(await r.text()).toContain('Liên kết này hiện không dùng được')
  })
  it('POST thiếu hay sai stepRunId → 404, không gọi runtime', async () => {
    reset()
    const s = await seedWaitingLink()
    for (const b of ['', 'a=1', 'stepRunId=', 'stepRunId=khong-phai-uuid', `stepRunId=${s.stepRunId}%27+OR+1%3D1`]) {
      expect((await resumePost(s.token, b)).status).toBe(404)
    }
    expect(calls).toHaveLength(0)
  })
  it('POST sai Content-Type → 415; tham số lặp → 400; thân quá 8 KB → 413; runtime lỗi → trang lỗi lịch sự', async () => {
    reset()
    const s = await seedWaitingLink()
    expect((await resumePost(s.token, '{}', '', { 'content-type': 'application/json' })).status).toBe(415)
    expect((await resumePost(s.token, `stepRunId=${s.stepRunId}&a=1&a=2`)).status).toBe(400)
    expect((await resumePost(s.token, `stepRunId=${s.stepRunId}&a=1`, '?a=2')).status).toBe(400)
    expect((await resumePost(s.token, `stepRunId=${s.stepRunId}&a=${'b'.repeat(9000)}`)).status).toBe(413)
    expect(calls).toHaveLength(0)
    reply = async () => { throw new RuntimeError('INVALID', 'Dữ liệu gửi kèm quá lớn (tối đa 8 KB)', 400) }
    expect((await resumePost(s.token, `stepRunId=${s.stepRunId}&a=1`)).status).toBe(413)
    reply = async () => { throw new Error('ECONNREFUSED') }
    const r = await resumePost(s.token, `stepRunId=${s.stepRunId}&a=1`)
    expect(r.status).toBe(503); expect(await r.text()).not.toContain('ECONNREFUSED')
  })
  it('token cũ mở lại khi lần chạy đã qua bước chờ → không dùng được', async () => {
    const s = await seedWaitingLink()
    await api.deps.systemDb.update(schema.workflowStepRun).set({ status: 'succeeded', waitReason: null }).where(eq(schema.workflowStepRun.id, s.stepRunId))
    const r = await tiep(s.token)
    expect(r.status).toBe(404); expect(await r.text()).toContain('Liên kết này hiện không dùng được')
  })
})

describe('khoá link dùng chung với runtime', () => {
  it('workflowLinkSecret là hàm của khoá chủ: ổn định, khác khoá khác', () => {
    const m = randomBytes(32)
    expect(workflowLinkSecret(m).equals(workflowLinkSecret(Buffer.from(m)))).toBe(true)
    expect(workflowLinkSecret(m).equals(workflowLinkSecret(randomBytes(32)))).toBe(false)
    expect(workflowLinkSecret(m)).toHaveLength(32)
  })
})

describe('runtime thật cùng khoá chủ với API', () => {
  let real: TestApi
  beforeAll(async () => {
    real = await startTestApi({ runtime: 'real' })
    const db = real.deps.systemDb
    await db.insert(schema.user).values({ id: 'u1', name: 'Lan', email: 'lan@x.vn' })
    await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
    await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
    await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(real.deps.env.masterKey, 's1') })
    await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  }, 60_000)
  afterAll(async () => { await real?.close() })

  it('link do runtime đặt vào tin nhắn mở được ở API, bấm xong lần chạy đi tiếp', async () => {
    const db = real.deps.systemDb, master = real.deps.env.masterKey
    const g: Graph = {
      steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }), S('s_send0001', 'send.message', 'Gửi link', { to: 'member', userIds: ['u1'], text: 'Bấm: {{run.resume_link}}' }),
        S('s_link0001', 'wait.link', 'Chờ bấm', { hours: 24 }), S('s_send0002', 'send.message', 'Xong', { to: 'member', userIds: ['u1'], text: 'Đã bấm' })],
      edges: [{ from: 's_trig0001', port: 'next', to: 's_send0001' }, { from: 's_send0001', port: 'done', to: 's_link0001' }, { from: 's_link0001', port: 'clicked', to: 's_send0002' }],
    } as Graph
    const w = await db.transaction((tx) => createWorkflow(tx, { orgId: 'o1', spaceId: 's1', userId: 'u1', name: 'Chờ link' }))
    const cur = await db.transaction((tx) => getWorkflow(tx, w.id))
    await db.transaction((tx) => saveWorkflowDraft(tx, { id: w.id, graph: g, revision: cur.draftRevision }))
    await db.transaction((tx) => publishWorkflowVersion(tx, master, { id: w.id, userId: 'u1', note: null }))
    const { runId } = await real.deps.runtime.workflows('start', { workflowId: w.id, mode: 'real', trigger: 'manual', input: {}, runAs: 'u1' }) as { runId: string }
    let token = ''
    await vi.waitFor(async () => {
      const rows = await db.select().from(schema.notification).where(eq(schema.notification.type, 'workflow.message'))
      const m = rows.map((r) => /\/w\/resume\/(\S+)/.exec(r.body ?? '')?.[1]).find(Boolean)
      if (!m) throw new Error('chưa có tin')
      token = m
    }, { timeout: 15_000 })
    expect(readLinkToken(token, workflowLinkSecret(master))).toBe(runId)
    // Tin đi trước, bước chờ link mở ngay sau đó: đợi trang có thật.
    const g1 = await vi.waitFor(async () => { const r = await real.request(`/w/resume/${token}`); expect(r.status).toBe(200); return r }, { timeout: 15_000 })
    const stepRunId = /name="stepRunId" value="([^"]+)"/.exec(await g1.text())![1]!
    const p = await real.request(`/w/resume/${token}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `stepRunId=${stepRunId}&ketqua=ok` })
    expect(p.status).toBe(200); expect(await p.text()).toContain('Đã tiếp tục')
    await vi.waitFor(async () => {
      const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
      expect(run!.status).toBe('succeeded')
    }, { timeout: 15_000 })
    // bấm lần hai: bước đã qua
    const again = await real.request(`/w/resume/${token}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `stepRunId=${stepRunId}` })
    expect(again.status).toBe(404)
  }, 60_000)
  const rpost = (code: string, body: string, ip = newIp()) => real.request(`/f/${code}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip }, body })
  const runsOf = (wid: string) => real.deps.systemDb.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, wid))
  async function realForm(o: { fields?: unknown[]; steps?: unknown[]; edges?: unknown[] } = {}) {
    const db = real.deps.systemDb, master = real.deps.env.masterKey
    const g: Graph = {
      steps: [S('s_form0001', 'trigger.form', 'Biểu mẫu', { title: 'Đăng ký', intro: '', fields: o.fields ?? FIELDS, thanks: 'Cảm ơn' }), ...(o.steps ?? [S('s_wait0001', 'wait.delay', 'Chờ', { mode: 'for', minutes: 60 })])],
      edges: o.edges ?? [{ from: 's_form0001', port: 'next', to: 's_wait0001' }],
    } as Graph
    const w = await db.transaction((tx) => createWorkflow(tx, { orgId: 'o1', spaceId: 's1', userId: 'u1', name: 'Form thật' }))
    const cur = await db.transaction((tx) => getWorkflow(tx, w.id))
    await db.transaction((tx) => saveWorkflowDraft(tx, { id: w.id, graph: g, revision: cur.draftRevision }))
    await db.transaction((tx) => publishWorkflowVersion(tx, master, { id: w.id, userId: 'u1', note: null }))
    const r = await db.transaction((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now: new Date() }))
    return { id: w.id, code: r.formCode! }
  }
  const idOf = async (code: string) => /name="submitId" value="([^"]+)"/.exec(await (await real.request(`/f/${code}`)).text())![1]!

  it('form → lần chạy thật tainted, số tuỳ chọn trống dùng được trong {{...}}', async () => {
    const { id, code } = await realForm({ steps: [S('s_send0001', 'send.message', 'Báo', { to: 'member', userIds: ['u1'], text: 'Tuổi=[{{s_form0001.tuoi}}] tên={{s_form0001.ten}}' })], edges: [{ from: 's_form0001', port: 'next', to: 's_send0001' }] })
    const r = await rpost(code, `${form({ ...GOOD, ten: 'Mai', tuoi: '' })}&submitId=${await idOf(code)}`)
    expect(r.status).toBe(200)
    await vi.waitFor(async () => {
      const [run] = await runsOf(id)
      expect(run).toMatchObject({ trigger: 'form', mode: 'real', tainted: true, status: 'succeeded' })
    }, { timeout: 15_000 })
    const rows = await real.deps.systemDb.select().from(schema.notification).where(eq(schema.notification.type, 'workflow.message'))
    expect(rows.some((n) => n.body === 'Tuổi=[] tên=Mai')).toBe(true)
  }, 60_000)

  it('bấm đúp, gửi lại sau timeout, hai POST đồng thời cùng submitId → đúng một lần chạy', async () => {
    const { id, code } = await realForm()
    const sid = await idOf(code)
    const body = `${form(GOOD)}&submitId=${sid}`
    expect((await rpost(code, body)).status).toBe(200)
    expect((await rpost(code, body)).status).toBe(200)
    // gửi lại sau timeout: client hết hạn chờ nhưng phía runtime đã tạo lần chạy
    const slow = real.deps.runtime.workflows.bind(real.deps.runtime)
    const keep = real.deps.runtime.workflows
    real.deps.runtime.workflows = async (op, b) => { await slow(op, b); throw new DOMException('hết hạn', 'TimeoutError') }
    const sid2 = await idOf(code)
    const t = await rpost(code, `${form(GOOD)}&submitId=${sid2}`)
    real.deps.runtime.workflows = keep
    expect(t.status).toBe(503)
    expect((await rpost(code, `${form(GOOD)}&submitId=${sid2}`)).status).toBe(200)
    const sid3 = await idOf(code)
    const rs = await Promise.all(Array.from({ length: 6 }, () => rpost(code, `${form(GOOD)}&submitId=${sid3}`)))
    expect(rs.map((x) => x.status)).toEqual(Array(6).fill(200))
    expect(await runsOf(id)).toHaveLength(3)
    // cùng submitId nhưng nội dung khác (form mở sẵn rồi sửa, hay trình duyệt giữ ô ẩn): không bị nuốt, thành lần chạy mới
    const sid4 = await idOf(code)
    expect((await rpost(code, `${form(GOOD)}&submitId=${sid4}`)).status).toBe(200)
    expect((await rpost(code, `${form({ ...GOOD, ten: 'Người khác' })}&submitId=${sid4}`)).status).toBe(200)
    expect((await rpost(code, `${form({ ...GOOD, ten: 'Người khác' })}&submitId=${sid4}`)).status).toBe(200)
    expect(await runsOf(id)).toHaveLength(5)
  }, 60_000)

  it('LIMIT thật: đủ 200 lần form trong giờ → 429, nhưng chạy tay vẫn chạy được (trần riêng)', async () => {
    const { id, code } = await realForm()
    const db = real.deps.systemDb, master = real.deps.env.masterKey
    await db.transaction(async (tx) => {
      const wf = await getWorkflow(tx, id)
      for (let i = 0; i < 200; i++) await insertRun(tx, master, { workflow: wf, versionId: wf.currentVersionId, graphSnapshot: null, mode: 'real', trigger: 'form', input: {}, tainted: true, runAs: 'u1', status: 'queued' })
    })
    const r = await rpost(code, `${form(GOOD)}&submitId=${await idOf(code)}`)
    expect(r.status).toBe(429); expect(await r.text()).toContain('quá nhiều')
    // Chạy tay chỉ có với bản xuất bản có kích hoạt thủ công: dựng workflow thủ công, nhét 200 lượt form vào đó, chạy tay vẫn qua.
    const g: Graph = { steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }), S('s_wait0001', 'wait.delay', 'Chờ', { mode: 'for', minutes: 60 })], edges: [{ from: 's_trig0001', port: 'next', to: 's_wait0001' }] } as Graph
    const mw = await db.transaction((tx) => createWorkflow(tx, { orgId: 'o1', spaceId: 's1', userId: 'u1', name: 'Tay thật' }))
    const cur = await db.transaction((tx) => getWorkflow(tx, mw.id))
    await db.transaction((tx) => saveWorkflowDraft(tx, { id: mw.id, graph: g, revision: cur.draftRevision }))
    await db.transaction((tx) => publishWorkflowVersion(tx, master, { id: mw.id, userId: 'u1', note: null }))
    await db.transaction(async (tx) => {
      const wf = await getWorkflow(tx, mw.id)
      for (let i = 0; i < 200; i++) await insertRun(tx, master, { workflow: wf, versionId: wf.currentVersionId, graphSnapshot: null, mode: 'real', trigger: 'form', input: {}, tainted: true, runAs: 'u1', status: 'queued' })
    })
    const manual = await real.deps.runtime.workflows('start', { workflowId: mw.id, mode: 'real', trigger: 'manual', input: {}, runAs: 'u1' }) as { runId: string }
    expect(manual.runId).toBeTruthy()
  }, 60_000)

  it('workflow lưu trữ, runAs null, mã đã xoay → 404, không tạo lần chạy', async () => {
    const db = real.deps.systemDb
    const a = await realForm(); const b = await realForm(); const c = await realForm()
    const ids = await Promise.all([a, b, c].map((x) => idOf(x.code)))
    await db.transaction((tx) => archiveWorkflow(tx, { id: a.id, now: new Date() }))
    await db.update(schema.workflow).set({ runAs: null }).where(eq(schema.workflow.id, b.id))
    await db.transaction((tx) => rotateFormCode(tx, c.id))
    for (const [x, sid] of [[a, ids[0]], [b, ids[1]], [c, ids[2]]] as const) {
      expect((await real.request(`/f/${x.code}`)).status).toBe(404)
      expect((await rpost(x.code, `${form(GOOD)}&submitId=${sid}`)).status).toBe(404)
      expect(await runsOf(x.id)).toHaveLength(0)
    }
  }, 60_000)

  it('hai POST link đồng thời qua HTTP → chỉ một cái áp dụng, cái kia "không dùng được"', async () => {
    const db = real.deps.systemDb, master = real.deps.env.masterKey
    const g: Graph = { steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }), S('s_link0001', 'wait.link', 'Chờ bấm', { hours: 24 }), S('s_wait0001', 'wait.delay', 'Chờ', { mode: 'for', minutes: 60 })],
      edges: [{ from: 's_trig0001', port: 'next', to: 's_link0001' }, { from: 's_link0001', port: 'clicked', to: 's_wait0001' }] } as Graph
    const w = await db.transaction((tx) => createWorkflow(tx, { orgId: 'o1', spaceId: 's1', userId: 'u1', name: 'Link đôi' }))
    const cur = await db.transaction((tx) => getWorkflow(tx, w.id))
    await db.transaction((tx) => saveWorkflowDraft(tx, { id: w.id, graph: g, revision: cur.draftRevision }))
    await db.transaction((tx) => publishWorkflowVersion(tx, master, { id: w.id, userId: 'u1', note: null }))
    const { runId } = await real.deps.runtime.workflows('start', { workflowId: w.id, mode: 'real', trigger: 'manual', input: {}, runAs: 'u1' }) as { runId: string }
    const token = linkToken(runId, workflowLinkSecret(master))
    let stepRunId = ''
    await vi.waitFor(async () => {
      const h = await (await real.request(`/w/resume/${token}`)).text()
      stepRunId = /name="stepRunId" value="([^"]+)"/.exec(h)?.[1] ?? ''
      expect(stepRunId).not.toBe('')
    }, { timeout: 15_000 })
    const rs = await Promise.all(Array.from({ length: 5 }, () => real.request(`/w/resume/${token}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `stepRunId=${stepRunId}&k=v` })))
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1)
    expect(rs.filter((r) => r.status === 404)).toHaveLength(4)
  }, 60_000)
  it('ARIS_APP_ORIGIN: Host khác origin đó thì /f và /w/resume 404; đúng Host thì phục vụ (không đặt thì phục vụ mọi Host)', async () => {
    const { code } = await seedForm()
    const link = await seedWaitingLink()
    const routes = workflowPublicRoutes({ ...api.deps, env: { ...api.deps.env, appOrigin: 'http://apps.localhost:3200' } })
    const ip = { 'x-forwarded-for': newIp() }
    expect((await routes.request(`http://localhost:3100/f/${code}`, { headers: ip })).status).toBe(404)
    expect((await routes.request(`http://localhost:3100/w/resume/${link.token}`, { headers: ip })).status).toBe(404)
    expect((await routes.request(`http://localhost:3100/f/${code}`, { method: 'POST', headers: { ...ip, 'content-type': 'application/x-www-form-urlencoded' }, body: withId(form(GOOD)) })).status).toBe(404)
    expect((await routes.request(`http://apps.localhost:3200/f/${code}`, { headers: ip })).status).toBe(200)
    expect((await routes.request(`http://apps.localhost:3200/w/resume/${link.token}`, { headers: ip })).status).toBe(200)
    const plain = workflowPublicRoutes({ ...api.deps, env: { ...api.deps.env, appOrigin: undefined } })
    expect((await plain.request(`http://bat-ky.localhost:3100/f/${code}`, { headers: ip })).status).toBe(200)
  })
})
