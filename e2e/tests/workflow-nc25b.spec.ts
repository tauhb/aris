import { mkdirSync } from 'node:fs'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import pg from 'pg'
import { audit, hoverAudit, setTheme } from './audit.ts'
import { onboard, signUp } from './helpers.ts'

// NC25b Task 9: ba cách kích hoạt mới chạy thật từ đầu tới cuối.
// 1. Sửa cột theo dõi của một dòng → bộ giao gộp 10 giây → workflow chạy (sửa cột không theo dõi thì không chạy).
// 2. Người nhờ bot (model giả) chạy quy trình Được gọi → thẻ duyệt "Chạy quy trình" → duyệt → lần chạy dưới tên người nhờ. Quy trình dừng ở Chờ duyệt
//    nên tool trả ngay "đang chờ" và chat hiện thẻ kết quả; duyệt ở Hôm nay thì thẻ đổi "đã chạy xong" (không mở lượt bot mới).
// 3. Trang App gọi qua hộp xác nhận của Aris: ở workflow-nc25b-app.spec.ts (không lặp ở đây). Form kích hoạt dòng sửa: workflow-nc25b-row-edit.spec.ts;
//    màn 6 "ai được gọi" và các trạng thái thẻ kết quả: workflow-nc25b-call.spec.ts.
// Ảnh sáng/tối/hover/390 vào NC25B_SHOTS (mặc định thư mục shots), tên nc25b-*.
const SHOTS = process.env.NC25B_SHOTS ?? `${import.meta.dirname}/../shots`
const EMAIL = 'ha@anphat-nc25b-e2e.vn'
const bad: string[] = []

test.describe.configure({ mode: 'serial' })
test.use({ actionTimeout: 15_000 })

let ctx: BrowserContext
let page: Page
const ids = { space: '', table: '', log: '', wfRow: '', wfCall: '', bot: '' }

/** `phone`: việc làm sau khi thu về 390 (ví dụ mở lại khung chat, vì /app ở điện thoại mở danh sách bot). */
async function shot(p: Page, name: string, o: { mobile?: boolean; phone?: () => Promise<void>; primary?: Locator; secondary?: Locator; full?: boolean } = {}) {
  mkdirSync(SHOTS, { recursive: true })
  const prev = await p.evaluate(() => document.documentElement.dataset.theme ?? null)
  const hoverShot = async (loc: Locator, tag: string, t: 'light' | 'dark') => {
    await loc.scrollIntoViewIfNeeded().catch(() => undefined)
    await loc.hover({ timeout: 4000 }).catch(() => undefined)
    await p.waitForTimeout(300)
    const b = await loc.boundingBox({ timeout: 3000 }).catch(() => null)
    if (!b) { bad.push(`[${name}] không tìm thấy nút để rê chuột (${tag})`); return }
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
    if (o.phone) await o.phone()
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

/** Ở 390, /app hiện danh sách bot: mở thẳng khung chat với bot rồi cuộn tới khối cần chụp. */
const openChat = (target: () => Locator) => async () => {
  await page.goto(`/app/${ids.bot}`)
  await expect(target()).toBeVisible({ timeout: 20_000 })
  await target().scrollIntoViewIfNeeded()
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
const runsOf = (wf: string) => sql<{ id: string; status: string; trigger: string; run_as: string | null; triggered_by: string | null }>(
  'select id, status, trigger, run_as, triggered_by from workflow_run where workflow_id = $1 order by created_at', [wf])

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  ctx = await browser.newContext({ baseURL: process.env.ARIS_E2E_WEB, viewport: { width: 1440, height: 900 } })
  page = await ctx.newPage()
  await signUp(page, 'Thu Hà', EMAIL)
  await onboard(page)
  ids.space = (await rpc<Array<{ id: string }>>('spaces/list', undefined))[0]!.id
})
test.afterAll(async () => { await ctx.close() })

test('sửa cột theo dõi thì workflow chạy; sửa cột khác thì không; lịch sử ghi "Dòng trong bảng"; ảnh sáng, tối, hover, 390', async () => {
  test.setTimeout(300_000)
  ids.table = (await rpc<{ id: string }>('tables/create', { spaceId: ids.space, name: 'Khách hàng NC25b e2e', columns: [
    { id: 'c_ten', name: 'Tên', type: 'text' }, { id: 'c_tt', name: 'Trạng thái', type: 'text' }, { id: 'c_no', name: 'Còn nợ', type: 'number', number: { decimals: 0 } }] })).id
  ids.log = (await rpc<{ id: string }>('tables/create', { spaceId: ids.space, name: 'Nhật ký NC25b e2e', columns: [{ id: 'c_note', name: 'Ghi chú', type: 'text' }] })).id
  const T = 's_trig0001', W = 's_twri0001'
  ids.wfRow = (await rpc<{ id: string }>('workflows/create', { spaceId: ids.space, name: 'Báo khi đổi trạng thái NC25b', graph: {
    steps: [
      { id: T, kind: 'trigger.table_row', name: 'Đổi trạng thái', config: { tableId: ids.table, filters: [], on: 'updated', watch: ['c_tt'] }, pos: { x: 360, y: 40 } },
      { id: W, kind: 'table.write', name: 'Ghi nhật ký', config: { tableId: ids.log, mode: 'add', values: { c_note: 'Đã thấy đổi trạng thái' } }, pos: { x: 360, y: 230 } },
    ],
    edges: [{ from: T, port: 'next', to: W }] } })).id
  await rpc('workflows/publish', { id: ids.wfRow })
  await rpc('workflows/enable', { id: ids.wfRow })

  // Dòng mới (kích hoạt chỉ "Sửa dòng") và sửa cột không theo dõi: không chạy.
  let row = await rpc<{ id: string; revision: number }>('tables/rows/create', { tableId: ids.table, values: { c_ten: 'Nội thất An Cư', c_tt: 'Mới', c_no: 12500000 } })
  row = await rpc('tables/rows/update', { tableId: ids.table, rowId: row.id, expectedRevision: row.revision, values: { c_no: 9000000 } })
  // Gộp 10 giây + vòng giao 15 giây: đợi quá hai vòng.
  await page.waitForTimeout(40_000)
  expect(await runsOf(ids.wfRow)).toEqual([])

  // Sửa cột theo dõi: một lần chạy, nguồn table_row, ghi đúng một dòng nhật ký.
  await rpc('tables/rows/update', { tableId: ids.table, rowId: row.id, expectedRevision: row.revision, values: { c_tt: 'Đã liên hệ' } })
  await expect.poll(async () => (await runsOf(ids.wfRow)).map((r) => r.status).join(','), { timeout: 120_000, intervals: [3_000] }).toBe('succeeded')
  expect((await runsOf(ids.wfRow))[0]!.trigger).toBe('table_row')
  expect((await sql<{ n: string }>('select count(*)::text as n from data_table_row where table_id = $1', [ids.log]))[0]!.n).toBe('1')

  await page.goto(`/app/workflow/${ids.wfRow}/runs`)
  await expect(page.getByRole('region', { name: 'Lịch sử chạy' })).toBeVisible()
  const item = page.getByRole('link').filter({ hasText: 'Dòng trong bảng' }).first()
  await expect(item).toBeVisible({ timeout: 30_000 })
  await expect(item).toContainText('Xong')
  await shot(page, 'row-edit-history', { mobile: true, primary: item })
  await item.click()
  await expect(page.getByRole('region', { name: 'Chi tiết lần chạy' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Chi tiết lần chạy' })).toContainText('Dòng trong bảng')
  await shot(page, 'row-edit-run', { mobile: true })
  expect(bad, bad.join('\n')).toEqual([])
})

test('bot gọi quy trình (model giả): thẻ duyệt "Chạy quy trình" cho người nhờ; duyệt thì chạy dưới tên người đó; thẻ kết quả đang chờ rồi xong; ảnh sáng, tối, hover, 390', async () => {
  test.setTimeout(240_000)
  const bots = await rpc<Array<{ id: string; name: string }>>('bots/list', { spaceId: ids.space })
  ids.bot = bots[0]!.id
  const me = (await sql<{ id: string }>('select id from "user" where email = $1', [EMAIL]))[0]!.id
  const T = 's_trig0001', A = 's_appr0001', R = 's_ret00001'
  ids.wfCall = (await rpc<{ id: string }>('workflows/create', { spaceId: ids.space, name: 'Gửi báo giá NC25b', graph: {
    steps: [
      { id: T, kind: 'trigger.call', name: 'Được gọi', config: { fields: [{ key: 'ten_khach', name: 'Tên khách', type: 'text', description: '', required: true }] }, pos: { x: 360, y: 40 } },
      { id: A, kind: 'wait.approval', name: 'Duyệt báo giá', config: { approvers: [me], proposal: `Gửi báo giá cho {{${T}.ten_khach}}?`, choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], hours: 72 }, pos: { x: 360, y: 230 } },
      { id: R, kind: 'flow.return', name: 'Trả kết quả', config: { fields: [{ key: 'ket_qua', name: 'Kết quả', value: `Đã soạn báo giá cho {{${T}.ten_khach}}` }] }, pos: { x: 360, y: 420 } },
    ],
    edges: [{ from: T, port: 'next', to: A }, { from: A, port: 'approve', to: R }] } })).id
  await rpc('workflows/publish', { id: ids.wfCall })
  await rpc('workflows/enable', { id: ids.wfCall })
  await rpc('workflows/setCallers', { id: ids.wfCall, callers: { workflows: true, bots: [{ botId: ids.bot, auto: false }] } })

  await page.goto('/app')
  const box = page.getByLabel('Tin nhắn', { exact: true })
  await box.fill('NC25B-E2E chạy báo giá cho Hòa Phát giúp chị')
  await box.press('Enter')
  const card = page.getByRole('article', { name: /muốn chạy quy trình/ })
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card).toContainText('Gửi báo giá NC25b')
  await expect(card).toContainText('Hòa Phát')
  await expect(card).toContainText('Thu Hà')
  // Không "Luôn cho phép": mỗi lần gọi một thẻ.
  await expect(card.getByRole('button', { name: /Luôn cho phép/ })).toHaveCount(0)
  expect(await runsOf(ids.wfCall)).toEqual([])
  await card.scrollIntoViewIfNeeded()
  await shot(page, 'bot-call-card', { mobile: true, phone: openChat(() => card), primary: card.getByRole('button', { name: 'Cho phép một lần' }), secondary: card.getByRole('button', { name: /Từ chối/ }).first() })

  await card.getByRole('button', { name: 'Cho phép một lần' }).click()
  await expect.poll(async () => (await runsOf(ids.wfCall)).map((r) => r.status).join(','), { timeout: 60_000, intervals: [2_000] }).toBe('waiting')
  const [run] = await runsOf(ids.wfCall)
  expect(run!.trigger).toBe('bot')
  expect(run!.run_as).toBe(me)
  expect(run!.triggered_by).toBe(me)

  // Lần chạy dừng ở Chờ duyệt: tool trả ngay, chat có thẻ kết quả "đang chờ", bot báo lại.
  const result = page.locator('.wf-chatcard').filter({ hasText: 'Gửi báo giá NC25b' })
  await expect(result).toContainText('đang chờ', { timeout: 30_000 })
  await expect(page.locator('.transcript').getByText('Em đã gửi chạy quy trình Gửi báo giá NC25b cho khách Hòa Phát')).toBeVisible({ timeout: 30_000 })
  await result.scrollIntoViewIfNeeded()
  await shot(page, 'bot-call-waiting', { mobile: true, phone: openChat(() => result), primary: result.getByRole('link', { name: 'Xem lần chạy' }) })

  // Người duyệt của workflow duyệt ở Hôm nay (bot không duyệt thay): lần chạy xong, thẻ trong chat đổi "đã chạy xong".
  const appr = page.getByRole('region', { name: 'Workflow chờ bạn duyệt' }).getByRole('article', { name: /Gửi báo giá NC25b/ })
  await expect(async () => {
    await page.goto('/app/today')
    await expect(appr).toHaveCount(1, { timeout: 4_000 })
  }).toPass({ timeout: 90_000, intervals: [2_000] })
  await appr.getByRole('button', { name: 'Duyệt', exact: true }).click()
  await expect.poll(async () => (await runsOf(ids.wfCall)).map((r) => r.status).join(','), { timeout: 60_000, intervals: [2_000] }).toBe('succeeded')
  const runsBefore = (await sql<{ n: string }>('select count(*)::text as n from run where bot_id = $1', [ids.bot]))[0]!.n
  await page.goto('/app')
  await expect(result).toContainText('đã chạy xong', { timeout: 30_000 })
  await result.scrollIntoViewIfNeeded()
  await shot(page, 'bot-call-done', { mobile: true, phone: openChat(() => result), primary: result.getByRole('link', { name: 'Xem lần chạy' }) })
  // Thẻ đổi trạng thái không mở lượt bot mới.
  expect((await sql<{ n: string }>('select count(*)::text as n from run where bot_id = $1', [ids.bot]))[0]!.n).toBe(runsBefore)
  await result.getByRole('link', { name: 'Xem lần chạy' }).click()
  await expect(page).toHaveURL(new RegExp(`/app/workflow/${ids.wfCall}/runs/${run!.id}$`))
  const detail = page.getByRole('region', { name: 'Chi tiết lần chạy' })
  await expect(detail).toContainText('Bot gọi')
  await expect(detail).not.toContainText('Chưa có kích hoạt')
  await shot(page, 'bot-call-run', { mobile: true })
  expect(bad, bad.join('\n')).toEqual([])
})
