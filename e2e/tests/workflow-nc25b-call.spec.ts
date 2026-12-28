import { mkdirSync } from 'node:fs'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { audit, hoverAudit, setTheme } from './audit.ts'
import { onboard, signUp } from './helpers.ts'

// NC25b Task 5: màn 6 (ai được gọi, kích hoạt "Được gọi") và thẻ kết quả của workflow trong chat, mở thật: ảnh sáng/tối/hover/390 vào NC25B_SHOTS (mặc định thư mục shots).
const SHOTS = process.env.NC25B_SHOTS ?? `${import.meta.dirname}/../shots`
const EMAIL = 'ha@anphat-nc25b-goi.vn'
const bad: string[] = []

test.describe.configure({ mode: 'serial' })
test.use({ actionTimeout: 15_000 })

let ctx: BrowserContext
let page: Page
const ids = { space: '', wf: '', bot1: '', bot2: '' }

async function shot(p: Page, name: string, o: { mobile?: boolean; primary?: Locator; secondary?: Locator; full?: boolean; clip?: Locator } = {}) {
  mkdirSync(SHOTS, { recursive: true })
  const prev = await p.evaluate(() => document.documentElement.dataset.theme ?? null)
  const snap = async (file: string) => { await (o.clip ? o.clip.screenshot({ path: file }) : p.screenshot({ path: file, fullPage: o.full })) }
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
    await snap(`${SHOTS}/nc25b-${name}${t === 'dark' ? '-dark' : ''}.png`)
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

const side = () => page.getByRole('complementary', { name: 'Cấu hình bước' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  ctx = await browser.newContext({ baseURL: process.env.ARIS_E2E_WEB, viewport: { width: 1440, height: 900 } })
  page = await ctx.newPage()
  await signUp(page, 'Thu Hà', EMAIL)
  await onboard(page)
})
test.afterAll(async () => { await ctx.close() })

test('màn 6: ai được gọi ở kích hoạt Được gọi; thêm, bật tự gọi, bỏ; lưu thật; ảnh sáng, tối, hover, 390', async () => {
  test.setTimeout(180_000)
  ids.space = (await rpc<Array<{ id: string }>>('spaces/list', undefined))[0]!.id
  ids.bot1 = (await rpc<{ id: string }>('bots/create', { spaceId: ids.space, name: 'Trợ lý Kinh doanh' })).id
  ids.bot2 = (await rpc<{ id: string }>('bots/create', { spaceId: ids.space, name: 'Trợ lý Kế toán' })).id
  ids.wf = (await rpc<{ id: string }>('workflows/create', { spaceId: ids.space, name: 'Gửi báo giá NC25b', graph: {
    steps: [{ id: 's_trig0001', kind: 'trigger.call', name: 'Được gọi', config: { fields: [{ key: 'ten_khach', name: 'Tên khách', type: 'text', description: '', required: true }] }, pos: { x: 360, y: 40 } }], edges: [] } })).id
  await rpc('workflows/setCallers', { id: ids.wf, callers: { workflows: true, bots: [{ botId: ids.bot1, auto: false }, { botId: ids.bot2, auto: true }] } })
  await page.goto(`/app/workflow/${ids.wf}`)
  await expect(page.getByRole('region', { name: 'Canvas Gửi báo giá NC25b' })).toBeVisible()
  await page.locator('.wf-node').filter({ hasText: 'Được gọi' }).first().click()
  await expect(side()).toBeVisible()
  const who = side().getByRole('group', { name: 'Ai được gọi' })
  await expect(who.getByText('Trợ lý Kinh doanh')).toBeVisible()
  await expect(who.getByText('Trợ lý Kế toán')).toBeVisible()
  await expect(who.getByRole('checkbox', { name: 'Tự gọi, không cần thẻ: Trợ lý Kế toán' })).toBeChecked()
  await expect(who).not.toContainText(ids.bot1)
  // Thu khung xuống 390 (xoay máy, thu cửa sổ): canvas chỉ đọc phải vẽ lại vừa khung, bước vẫn nằm trong vùng nhìn.
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(async () => {
    const b = await page.locator('.wf-node').filter({ hasText: 'Được gọi' }).first().boundingBox()
    expect(b && b.x >= 0 && b.x + b.width <= 390 && b.y >= 0 && b.y + b.height <= 844).toBe(true)
  }).toPass({ timeout: 5000 })
  await page.setViewportSize({ width: 1440, height: 900 })
  await who.scrollIntoViewIfNeeded()
  await shot(page, 'who-can-call', { mobile: true, primary: who.getByRole('checkbox', { name: 'Tự gọi, không cần thẻ: Trợ lý Kinh doanh' }), secondary: who.getByRole('button', { name: 'Thêm bot' }) })
  // Bật tự gọi cho bot thứ nhất, bỏ bot thứ hai: lưu thật ở máy chủ.
  await who.getByRole('checkbox', { name: 'Tự gọi, không cần thẻ: Trợ lý Kinh doanh' }).check()
  await who.getByRole('button', { name: 'Bỏ Trợ lý Kế toán' }).click()
  await expect(who.getByText('Trợ lý Kế toán')).toHaveCount(0)
  await page.reload()
  await page.locator('.wf-node').filter({ hasText: 'Được gọi' }).first().click()
  const again = side().getByRole('group', { name: 'Ai được gọi' })
  await expect(again.getByRole('checkbox', { name: 'Tự gọi, không cần thẻ: Trợ lý Kinh doanh' })).toBeChecked()
  await expect(again.getByText('Trợ lý Kế toán')).toHaveCount(0)
  // Thêm lại bot thứ hai bằng ô chọn.
  await again.getByRole('button', { name: 'Thêm bot' }).click()
  await expect(again.getByRole('combobox', { name: 'Chọn bot được gọi' })).toBeVisible()
  await shot(page, 'who-can-call-more', { primary: again.getByRole('combobox', { name: 'Chọn bot được gọi' }) })
  await again.getByRole('combobox', { name: 'Chọn bot được gọi' }).selectOption({ label: 'Trợ lý Kế toán' })
  await expect(again.getByText('Trợ lý Kế toán')).toBeVisible()
  expect(bad, bad.join('\n')).toEqual([])
})

/** Gắn các thẻ kết quả vào lịch sử thread ngay sau tin người đầu tiên (đường oRPC thật, chỉ thêm tin). Đường runtime đăng thẻ có test ở apps/runtime/test/workflow-call-tools.test.ts. */
async function injectRunCards(p: Page, after: string, cards: Array<Record<string, unknown>>) {
  await p.route('**/rpc/threads/history', async (route) => {
    const res = await route.fetch()
    const body = await res.json() as { json: { messages: Array<Record<string, any>> }; meta?: Array<[number, ...Array<string | number>]> }
    const msgs = body.json.messages
    const at = msgs.findIndex((m) => m.role === 'user' && JSON.stringify(m.blocks).includes(after))
    if (at < 0) return route.fulfill({ response: res, json: body })
    const base = msgs[at]!
    const reply = msgs.slice(at + 1).find((m) => m.role === 'bot')
    const add = cards.map((card, i) => ({ ...(reply ?? base), id: `e2e-wfrun-${i}`, role: 'bot', seq: base.seq + 0.1 * (i + 1), replyToId: null, reactions: [], blocks: [{ type: 'card', card }] }))
    msgs.splice(at + 1, 0, ...add)
    let meta = (body.meta ?? []).map((e) => (e[1] === 'messages' && typeof e[2] === 'number' && e[2] > at ? [e[0], e[1], e[2] + add.length, ...e.slice(3)] : e)) as Array<[number, ...Array<string | number>]>
    for (const e of body.meta ?? []) if (e[1] === 'messages' && e[2] === at) for (let i = 1; i <= add.length; i++) meta.push([e[0], 'messages', at + i, ...e.slice(3)] as [number, ...Array<string | number>])
    body.meta = meta
    await route.fulfill({ response: res, json: body })
  })
}

test('thẻ kết quả trong chat: đang chạy, chờ, xong, lỗi; mở lần chạy; ảnh sáng, tối, hover, 390', async () => {
  test.setTimeout(180_000)
  await page.goto('/app')
  const box = page.getByLabel('Tin nhắn', { exact: true })
  await box.fill('gửi báo giá cho khách Hòa Phát giúp chị')
  await box.press('Enter')
  await expect(page.locator('.transcript').getByText('gửi báo giá cho khách Hòa Phát giúp chị')).toBeVisible()
  await expect(page.getByRole('button', { name: /Dừng|Gửi/ }).first()).toBeVisible()
  const card = (status: string, name = 'Gửi báo giá NC25b') => ({ kind: 'workflow-run', runId: `e2e-run-${status}`, workflowId: ids.wf, name, status })
  await injectRunCards(page, 'gửi báo giá cho khách Hòa Phát', [card('running'), card('waiting'), card('succeeded'), card('failed', 'Nhắc công nợ khách quá hạn lâu ngày của chi nhánh miền Trung và miền Nam'), card('cancelled')])
  await page.reload()
  const rows = page.locator('.wf-chatcard')
  await expect(rows).toHaveCount(5, { timeout: 30_000 })
  await expect(rows.nth(0)).toContainText('Quy trình "Gửi báo giá NC25b" đang chạy')
  await expect(rows.nth(1)).toContainText('đang chờ')
  await expect(rows.nth(2)).toContainText('đã chạy xong')
  await expect(rows.nth(3)).toContainText('báo lỗi')
  await expect(rows.nth(4)).toContainText('đã huỷ')
  await rows.first().scrollIntoViewIfNeeded()
  await shot(page, 'result-card', { mobile: true, primary: rows.nth(2).getByRole('link', { name: 'Xem lần chạy' }) })
  await rows.nth(2).getByRole('link', { name: 'Xem lần chạy' }).click()
  await expect(page).toHaveURL(new RegExp(`/app/workflow/${ids.wf}/runs/e2e-run-succeeded$`))
  expect(bad, bad.join('\n')).toEqual([])
})
