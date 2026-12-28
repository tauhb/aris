import { mkdirSync } from 'node:fs'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import pg from 'pg'
import { audit, hoverAudit, setTheme } from './audit.ts'
import { fakeProviders, onboard, signUp } from './helpers.ts'

// NC25b Task 8: kích hoạt "Email tới" (màn 8) mở thật: form; bật cần Gmail; nối Gmail qua Google OAuth giả; runtime quét thật
// (ARIS_WORKFLOW_MAIL_MS = 2 giây ở global-setup) hộp Gmail giả (/gmail của máy chủ MCP giả, tên tool như Gmail MCP của Google).
// Không bao giờ gọi Gmail thật. Kiểm: thư đến trước lúc bật không chạy; chỉ thư khớp bộ lọc chạy, đúng một lần; thư của mình, thư tự động bị bỏ;
// lần chạy nhiễm, dưới người bật, nguồn "Email tới"; Gmail cần nối lại thì báo người bật đúng một lần.
// Ảnh sáng/tối/hover/390 vào NC25B_SHOTS (mặc định thư mục shots), tên nc25b-email-*.
const SHOTS = process.env.NC25B_SHOTS ?? `${import.meta.dirname}/../shots`
const EMAIL = 'ha@anphat-nc25b-email.vn'
const bad: string[] = []

test.describe.configure({ mode: 'serial' })
test.use({ actionTimeout: 15_000 })

let ctx: BrowserContext
let page: Page
const ids = { org: '', uid: '', space: '', wf: '', conn: '' }

async function shot(p: Page, name: string, o: { mobile?: boolean; primary?: Locator; secondary?: Locator; full?: boolean } = {}) {
  mkdirSync(SHOTS, { recursive: true })
  const prev = await p.evaluate(() => document.documentElement.dataset.theme ?? null)
  const hoverShot = async (loc: Locator, tag: string, t: 'light' | 'dark') => {
    await loc.scrollIntoViewIfNeeded().catch(() => undefined)
    await loc.hover({ timeout: 4000 }).catch(() => undefined)
    await p.waitForTimeout(300)
    const b = await loc.boundingBox({ timeout: 3000 }).catch(() => null)
    if (!b) { bad.push(`[${name}] không tìm thấy ô để rê chuột (${tag})`); return }
    const vp = p.viewportSize()!
    const x = Math.max(0, b.x - 160), y = Math.max(0, b.y - 70)
    await p.screenshot({ path: `${SHOTS}/nc25b-${name}-hover-${tag}${t === 'dark' ? '-dark' : ''}.png`, clip: { x, y, width: Math.min(vp.width - x, b.width + 320), height: Math.min(vp.height - y, b.height + 140) } })
    await p.mouse.move(0, 0)
  }
  for (const t of ['light', 'dark'] as const) {
    await setTheme(p, t)
    await p.waitForTimeout(500)
    await p.screenshot({ path: `${SHOTS}/nc25b-${name}${t === 'dark' ? '-dark' : ''}.png`, fullPage: o.full })
    for (const x of [...await audit(p), ...await hoverAudit(p)]) bad.push(`[${name} · ${t}] ${x}`)
    if (o.primary) await hoverShot(o.primary, 'chinh', t)
    if (o.secondary) await hoverShot(o.secondary, 'phu', t)
  }
  if (o.mobile) {
    await p.setViewportSize({ width: 390, height: 844 })
    for (const t of ['light', 'dark'] as const) {
      await setTheme(p, t)
      await p.waitForTimeout(500)
      await p.screenshot({ path: `${SHOTS}/nc25b-${name}-390${t === 'dark' ? '-dark' : ''}.png`, fullPage: o.full })
      for (const x of await audit(p)) bad.push(`[${name} · ${t} · 390] ${x}`)
    }
    await p.setViewportSize({ width: 1440, height: 900 })
  }
  await p.evaluate((t) => { if (t) { document.documentElement.dataset.theme = t; localStorage.setItem('aris.theme', t) } else { delete document.documentElement.dataset.theme; localStorage.removeItem('aris.theme') } }, prev)
  await p.waitForTimeout(300)
}

async function rpc<T = unknown>(path: string, input: unknown): Promise<T> {
  const r = await page.request.post(`/rpc/${path}`, { data: { json: input } })
  const body = await r.json().catch(() => null) as { json?: T } | null
  if (!r.ok()) throw new Error(`rpc ${path} ${r.status()}: ${JSON.stringify(body)}`)
  return body!.json as T
}
async function sql<T = Record<string, unknown>>(q: string, args: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: process.env.ARIS_E2E_DB })
  await c.connect()
  try { return (await c.query(q, args)).rows as T[] } finally { await c.end() }
}
type Cursor = { started_at: Date; fail_count: number; error: string | null; retry_at: Date | null; error_notified: boolean }
const cursorOf = async () => (await sql<Cursor>('select started_at, fail_count, error, retry_at, error_notified from workflow_mail_cursor where workflow_id = $1', [ids.wf]))[0] ?? null
const notesOf = () => sql<{ title: string; body: string; link: string }>(`select title, body, link from notification where user_id = $1 and type = 'workflow.failing' order by created_at`, [ids.uid])

const side = () => page.getByRole('complementary', { name: 'Cấu hình bước' })
const CTRL = () => process.env.ARIS_E2E_CTRL!
const ctl = async (path: string, q: Record<string, string> = {}) => { const r = await fetch(`${CTRL()}${path}?${new URLSearchParams(q)}`); expect(r.ok).toBe(true) }
/** Thêm một thư vào hộp Gmail giả (global-setup, /gmail của MCP giả). */
const addMail = (m: { id: string; threadId: string; from: string; to: string; subject: string; text: string; date: string; headers?: Record<string, string> }) => ctl('/gmail-add', { json: JSON.stringify(m) })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  ctx = await browser.newContext({ baseURL: process.env.ARIS_E2E_WEB, viewport: { width: 1440, height: 900 } })
  page = await ctx.newPage()
  await signUp(page, 'Thu Hà', EMAIL)
  await onboard(page)
  const [me] = await sql<{ org: string; uid: string }>(`select m.organization_id as org, u.id as uid from member m join "user" u on u.id = m.user_id where u.email = $1`, [EMAIL])
  ids.org = me!.org; ids.uid = me!.uid
  ids.space = (await rpc<Array<{ id: string }>>('spaces/list', undefined))[0]!.id
})
test.afterAll(async () => { await ctx.close() })

const T = 's_mail0001', D = 's_dela0001'

test('form "Email tới": Hộp thư, Người gửi chứa, Tiêu đề chứa, Nhãn, lỗi khi trống; ảnh sáng, tối, hover, 390', async () => {
  test.setTimeout(180_000)
  ids.wf = (await rpc<{ id: string }>('workflows/create', { spaceId: ids.space, name: 'Hoá đơn nhà cung cấp NC25b', graph: {
    steps: [
      { id: T, kind: 'trigger.email', name: 'Thư hoá đơn', config: { from: '@nhacungcap.vn', subject: 'Hoá đơn', label: '' }, pos: { x: 360, y: 40 } },
      { id: D, kind: 'wait.delay', name: 'Đợi', config: { mode: 'for', minutes: 5 }, pos: { x: 360, y: 230 } },
    ],
    edges: [{ from: T, port: 'next', to: D }] } })).id
  await page.goto(`/app/workflow/${ids.wf}`)
  await expect(page.getByRole('region', { name: 'Canvas Hoá đơn nhà cung cấp NC25b' })).toBeVisible()
  const node = page.locator('.wf-node').filter({ hasText: 'Từ @nhacungcap.vn' }).first()
  await expect(node).toContainText('Tiêu đề có "Hoá đơn"')
  await node.click()
  await expect(side()).toBeVisible()
  await expect(side().getByText('Gmail của người bật', { exact: true })).toBeVisible() // chữ, không phải ô nhập
  const from = side().getByLabel('Người gửi chứa')
  await expect(from).toHaveValue('@nhacungcap.vn')
  await expect(side().getByLabel('Tiêu đề chứa')).toHaveValue('Hoá đơn')
  await expect(side().getByLabel('Nhãn')).toHaveValue('')
  await expect(side().getByRole('alert')).toHaveCount(0)
  await shot(page, 'email-incoming', { mobile: true, primary: from, secondary: side().getByLabel('Nhãn') })

  // Xoá hết điều kiện: báo lỗi ngay ở form.
  await from.fill('')
  await side().getByLabel('Tiêu đề chứa').fill('')
  await expect(side().getByRole('alert')).toContainText('Cần ít nhất một điều kiện')
  await shot(page, 'email-incoming-empty')
  await from.fill('@nhacungcap.vn')
  await side().getByLabel('Tiêu đề chứa').fill('Hoá đơn')
  await expect(side().getByRole('alert')).toHaveCount(0)
  // Tự lưu nháp: đợi bộ lọc đã lưu về CSDL trước khi xuất bản ở test sau.
  await expect.poll(async () => (await sql<{ draft: { steps: Array<{ id: string; config: unknown }> } }>('select draft from workflow where id = $1', [ids.wf]))[0]!.draft.steps.find((x) => x.id === T)!.config, { timeout: 20_000 })
    .toEqual({ from: '@nhacungcap.vn', subject: 'Hoá đơn', label: '' })
  expect(bad, bad.join('\n')).toEqual([])
})

test('thư tới → lần chạy (Gmail giả qua MCP giả): bật cần Gmail; chỉ thư mới khớp bộ lọc chạy, một lần; lịch sử "Email tới"; mất kết nối báo một lần', async () => {
  test.setTimeout(300_000)
  await rpc('workflows/publish', { id: ids.wf })
  // Chưa nối Gmail: không bật được.
  await expect(rpc('workflows/enable', { id: ids.wf })).rejects.toThrow(/Cần nối Google trước khi bật/)

  // Nối Gmail qua Google OAuth giả (như connections.spec): công ty đặt Client ID/secret, người dùng bấm Nối Gmail.
  await rpc('orgConnect/set', { googleClientId: '482193640215-nc25b.apps.googleusercontent.com', googleClientSecret: 'gcs-e2e-nc25b' })
  await fakeProviders(ctx, () => EMAIL)
  await page.goto('/app/skills/connections')
  await expect(page.getByRole('heading', { level: 1, name: 'Kết nối của tôi' })).toBeVisible()
  const popup = page.waitForEvent('popup')
  await page.locator('.pg-main').getByRole('button', { name: 'Nối Gmail' }).click()
  await (await popup).waitForEvent('close', { timeout: 20_000 })
  await expect.poll(async () => (await sql<{ id: string }>(`select c.id from connection c join connector k on k.id = c.connector_id where k.kind = 'google_gmail' and c.user_id = $1 and c.status = 'ok'`, [ids.uid])).map((r) => r.id).join(','), { timeout: 20_000 }).not.toBe('')
  ids.conn = (await sql<{ id: string }>(`select c.id from connection c join connector k on k.id = c.connector_id where k.kind = 'google_gmail' and c.user_id = $1`, [ids.uid]))[0]!.id

  // Hộp thư giả: một thư khớp bộ lọc nhưng đến trước lúc bật (không được chạy).
  await ctl('/gmail-clear')
  await addMail({ id: 'm-cu', threadId: 't-cu', from: 'Kế toán <ke-toan@nhacungcap.vn>', to: EMAIL, subject: 'Hoá đơn tháng 10', text: 'Thư cũ', date: new Date(Date.now() - 60 * 60_000).toISOString() })
  const before = Date.now()
  await rpc('workflows/enable', { id: ids.wf })
  const [w] = await sql<{ mail_since: Date | null }>('select mail_since from workflow where id = $1', [ids.wf])
  expect(w!.mail_since!.getTime()).toBeGreaterThanOrEqual(before - 5_000)
  await expect.poll(async () => (await cursorOf())?.started_at.getTime() ?? 0, { timeout: 30_000 }).toBe(w!.mail_since!.getTime())

  // Thư mới: một thư khớp; một thư khác tiêu đề; thư của chính mình (tên hiển thị khớp bộ lọc); thư trả lời tự động.
  const now = () => new Date(Date.now() + 1_000).toISOString()
  await addMail({ id: 'm-khop', threadId: 't-khop', from: 'Kế toán <ke-toan@nhacungcap.vn>', to: EMAIL, subject: 'Hoá đơn tháng 11 số 0001284', text: 'Gửi chị hoá đơn tháng 11.\nTổng: 12.500.000đ', date: now() })
  await addMail({ id: 'm-khac', threadId: 't-khac', from: 'ke-toan@nhacungcap.vn', to: EMAIL, subject: 'Lịch giao hàng', text: 'Không phải hoá đơn', date: now() })
  await addMail({ id: 'm-minh', threadId: 't-minh', from: `Thu Hà (gửi @nhacungcap.vn) <${EMAIL}>`, to: 'ke-toan@nhacungcap.vn', subject: 'Re: Hoá đơn tháng 11', text: 'Thư của mình', date: now() })
  await addMail({ id: 'm-tudong', threadId: 't-tudong', from: 'ke-toan@nhacungcap.vn', to: EMAIL, subject: 'Hoá đơn: trả lời tự động', text: 'Tôi đang nghỉ', date: now(), headers: { 'Auto-Submitted': 'auto-replied' } })

  await expect.poll(async () => (await sql('select id from workflow_run where workflow_id = $1', [ids.wf])).length, { timeout: 60_000, intervals: [1_000] }).toBe(1)
  await page.waitForTimeout(8_000) // vài lượt quét nữa: không chạy trùng, thư bị bỏ không chạy
  const runs = await sql<{ id: string; trigger: string; tainted: boolean; run_as: string }>('select id, trigger, tainted, run_as from workflow_run where workflow_id = $1', [ids.wf])
  expect(runs).toHaveLength(1)
  expect(runs[0]).toMatchObject({ trigger: 'email', tainted: true, run_as: ids.uid })
  const seen = (await sql<{ message_id: string }>('select message_id from workflow_mail_seen where workflow_id = $1 order by message_id', [ids.wf])).map((r) => r.message_id)
  expect(seen).toEqual(['m-khac', 'm-khop', 'm-minh', 'm-tudong'])
  const calls = await (await fetch(`${CTRL()}/gmail-calls`)).json() as Array<{ name: string; args: Record<string, unknown> }>
  const q = calls.find((c) => c.name === 'search_messages')!.args.q as string // ưu tiên tìm theo thư
  expect(q).toMatch(/^from:"@nhacungcap\.vn" subject:"Hoá đơn" after:\d+/)
  expect(calls.filter((c) => c.name === 'get_message').map((c) => c.args.messageId)).not.toContain('m-cu')
  expect(calls.some((c) => !['search_messages', 'get_message'].includes(c.name))).toBe(false) // chỉ đọc, không gửi gì

  // Lịch sử: nguồn "Email tới".
  await page.goto(`/app/workflow/${ids.wf}/runs`)
  await expect(page.getByRole('region', { name: 'Lịch sử chạy' })).toBeVisible()
  const item = page.getByRole('link').filter({ hasText: 'Email tới' }).first()
  await expect(item).toBeVisible({ timeout: 30_000 })
  await shot(page, 'email-incoming-history', { mobile: true, primary: item })
  await item.click()
  await expect(page.getByRole('region', { name: 'Chi tiết lần chạy' })).toContainText('Email tới')
  await shot(page, 'email-incoming-run', { mobile: true })

  // Gmail cần nối lại: báo người bật ngay, đúng một lần dù quét lại nhiều lượt; không thêm lần chạy.
  expect(await notesOf()).toEqual([])
  await sql(`update connection set status = 'needs_reauth' where id = $1`, [ids.conn])
  await expect.poll(async () => (await notesOf()).length, { timeout: 60_000, intervals: [1_000] }).toBe(1)
  let cur = (await cursorOf())!
  expect(cur.fail_count).toBe(1)
  expect(cur.error).toBe('Gmail của người bật chưa nối hoặc cần nối lại')
  expect(cur.retry_at!.getTime() - Date.now()).toBeGreaterThan(4 * 60_000)
  await sql('update workflow_mail_cursor set retry_at = null where workflow_id = $1', [ids.wf])
  await expect.poll(async () => (await cursorOf())!.fail_count, { timeout: 60_000, intervals: [1_000] }).toBe(2)
  cur = (await cursorOf())!
  expect(cur.error_notified).toBe(true)
  const notes = await notesOf()
  expect(notes).toHaveLength(1)
  expect(notes[0]!.title).toBe('Quy trình "Hoá đơn nhà cung cấp NC25b" chưa đọc được Gmail')
  expect(notes[0]!.link).toBe(`/app/workflow/${ids.wf}`)
  expect(await sql('select id from workflow_run where workflow_id = $1', [ids.wf])).toHaveLength(1)
  expect(bad, bad.join('\n')).toEqual([])
})
