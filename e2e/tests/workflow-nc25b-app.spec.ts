import { mkdirSync } from 'node:fs'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { audit, hoverAudit, setTheme } from './audit.ts'
import { onboard, signUp } from './helpers.ts'

// NC25b Task 6: trang App gọi workflow, mở thật. Bot đăng trang có nút (aris-app.js, kịch bản ở global-setup.ts scriptApps);
// chủ trang gắn quy trình Được gọi ở tab Quy trình; bấm nút trong khung: hộp xác nhận của Aris (màn 7) ngoài iframe; Chạy thì trang nhận
// trạng thái (và kết quả khi bật "Cho trang đọc kết quả" ở khối Trang App, màn 6); Không chạy thì trang nhận TU_CHOI.
// Ảnh sáng/tối/hover/390 vào NC25B_SHOTS (mặc định thư mục shots).
const SHOTS = process.env.NC25B_SHOTS ?? `${import.meta.dirname}/../shots`
const EMAIL = 'ha@anphat-nc25b-app.vn'
const TITLE = 'Báo giá nhanh'
const WF = 'Gửi báo giá'
const bad: string[] = []

test.describe.configure({ mode: 'serial' })
test.use({ actionTimeout: 15_000 })

let ctx: BrowserContext
let page: Page
const ids = { space: '', wf: '', detail: '' }

async function shot(p: Page, name: string, o: { mobile?: boolean; primary?: Locator; secondary?: Locator } = {}) {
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
    await p.screenshot({ path: `${SHOTS}/nc25b-${name}${t === 'dark' ? '-dark' : ''}.png` })
    for (const x of [...await audit(p), ...await hoverAudit(p)]) bad.push(`[${name} · ${t}] ${x}`)
    if (o.primary) await hoverShot(o.primary, 'chinh', t)
    if (o.secondary) await hoverShot(o.secondary, 'phu', t)
  }
  if (o.mobile) {
    await p.setViewportSize({ width: 390, height: 844 })
    for (const t of ['light', 'dark'] as const) {
      await setTheme(p, t)
      await p.waitForTimeout(500)
      await p.screenshot({ path: `${SHOTS}/nc25b-${name}-390${t === 'dark' ? '-dark' : ''}.png` })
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

async function send(p: Page, text: string) {
  const box = p.getByLabel('Tin nhắn', { exact: true })
  await box.fill(text)
  await box.press('Enter')
}

/** Chế độ Hỏi: thẻ đăng trang chờ duyệt; cho phép một lần tới khi thấy thẻ xem trước. */
async function allowUntilPreview(p: Page) {
  const preview = p.getByRole('group', { name: `Trang ${TITLE}` })
  const publish = p.getByRole('article', { name: /muốn đăng trang App/ })
  for (let i = 0; i < 3; i++) {
    await expect(publish.or(preview).first()).toBeVisible({ timeout: 30_000 })
    if (await preview.isVisible()) return
    await publish.getByRole('button', { name: 'Cho phép một lần' }).click()
    await expect(publish).toHaveCount(0, { timeout: 20_000 })
  }
}

const frame = () => page.frameLocator(`iframe[title^="Xem trước ${TITLE} v"]`)
const dialog = () => page.getByRole('alertdialog', { name: `Chạy "${WF}"?` })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  ctx = await browser.newContext({ baseURL: process.env.ARIS_E2E_WEB, viewport: { width: 1440, height: 900 } })
  page = await ctx.newPage()
  await signUp(page, 'Thu Hà', EMAIL)
  await onboard(page)
})
test.afterAll(async () => { await ctx.close() })

test('tab Quy trình: chủ trang gắn quy trình Được gọi bằng mã gợi ý; màn 6 khối Trang App; ảnh sáng, tối, hover, 390', async () => {
  test.setTimeout(240_000)
  ids.space = (await rpc<Array<{ id: string }>>('spaces/list', undefined))[0]!.id
  const T = 's_trig0001', R = 's_ret00001'
  const f = (key: string, name: string, type = 'text') => ({ key, name, type, description: '', required: false })
  ids.wf = (await rpc<{ id: string }>('workflows/create', { spaceId: ids.space, name: WF, graph: {
    steps: [
      { id: T, kind: 'trigger.call', name: 'Được gọi', config: { fields: [f('khach', 'Khách'), f('email', 'Email'), f('tien', 'Số tiền', 'number'), f('ghi_chu', 'Ghi chú')] }, pos: { x: 360, y: 40 } },
      { id: R, kind: 'flow.return', name: 'Trả kết quả', config: { fields: [{ key: 'ket_qua', name: 'Kết quả', value: `Đã nhận báo giá cho {{${T}.khach}}` }] }, pos: { x: 360, y: 230 } },
    ],
    edges: [{ from: T, port: 'next', to: R }] } })).id
  await rpc('workflows/publish', { id: ids.wf })
  await rpc('workflows/enable', { id: ids.wf })

  await send(page, 'Làm trang báo giá nhanh nc25b')
  await allowUntilPreview(page)
  await page.getByRole('group', { name: `Trang ${TITLE}` }).getByRole('link', { name: 'Mở trang' }).click()
  await expect(page).toHaveURL(/\/app\/app-pages\/[0-9a-f-]+$/)
  ids.detail = page.url()

  await page.getByRole('tab', { name: 'Quy trình' }).click()
  await expect(page).toHaveURL(/\/workflows$/)
  const sec = page.getByRole('region', { name: 'Quy trình gọi từ trang' })
  await expect(sec.getByText('Trang chưa gắn quy trình nào.')).toBeVisible()
  await sec.getByRole('combobox').selectOption({ label: WF })
  await expect(sec.getByRole('textbox')).toHaveValue('gui-bao-gia')
  await shot(page, 'app-link', { primary: sec.getByRole('button', { name: 'Gắn' }) })
  await sec.getByRole('button', { name: 'Gắn' }).click()
  await expect(sec.getByText("aris.runWorkflow('gui-bao-gia', { … })")).toBeVisible()
  await expect(sec.getByText('Chạy dưới tên Thu Hà')).toBeVisible()
  await shot(page, 'app-workflows', { mobile: true, primary: sec.getByRole('button', { name: `Bỏ gắn ${WF}` }), secondary: sec.getByRole('button', { name: 'Chép' }) })

  // Màn 6: khối Trang App ở kích hoạt Được gọi; bật "Cho trang đọc kết quả" (lưu thật).
  await page.goto(`/app/workflow/${ids.wf}`)
  await page.locator('.wf-node').filter({ hasText: 'Được gọi' }).first().click()
  const blk = page.getByRole('complementary', { name: 'Cấu hình bước' }).getByRole('group', { name: 'Trang App' })
  await expect(blk.getByText(TITLE)).toBeVisible()
  await expect(blk.getByText('gui-bao-gia')).toBeVisible()
  await blk.scrollIntoViewIfNeeded()
  await shot(page, 'app-read-result', { primary: blk.getByRole('checkbox', { name: 'Cho trang đọc kết quả' }) })
  await blk.getByRole('checkbox', { name: 'Cho trang đọc kết quả' }).check()
  await page.reload()
  await page.locator('.wf-node').filter({ hasText: 'Được gọi' }).first().click()
  await expect(page.getByRole('complementary', { name: 'Cấu hình bước' }).getByRole('group', { name: 'Trang App' }).getByRole('checkbox', { name: 'Cho trang đọc kết quả' })).toBeChecked()
  expect(bad, bad.join('\n')).toEqual([])
})

test('màn 7: bấm nút trong trang → hộp xác nhận của Aris ngoài khung; Chạy trả trạng thái và kết quả; Không chạy trả TU_CHOI; ảnh sáng, tối, hover, 390', async () => {
  test.setTimeout(180_000)
  await page.goto(ids.detail)
  await expect(frame().getByRole('heading', { name: TITLE })).toBeVisible({ timeout: 20_000 })
  await expect(frame().getByRole('button', { name: 'Gửi báo giá' })).toBeEnabled()
  await frame().getByRole('button', { name: 'Gửi báo giá' }).click()
  const dlg = dialog()
  await expect(dlg).toBeVisible()
  await expect(dlg).toContainText(`Trang "${TITLE}" muốn chạy workflow này.`)
  await expect(dlg).toContainText('Nội thất An Cư')
  await expect(dlg).toContainText('Thu Hà (người bật)')
  await expect(dlg.getByRole('button', { name: 'Không chạy' })).toBeFocused()
  await expect(dlg.getByRole('button', { name: 'Chạy', exact: true })).toBeEnabled()
  // Ghi chú dài: cuộn trong hộp, hộp không tràn màn.
  const kv = dlg.locator('.app-run-kv')
  expect(await kv.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true)
  await expect(dlg.locator('.app-run-as')).toBeInViewport()
  await expect(kv.getByText('Chạy dưới tên')).toHaveCount(0)
  await shot(page, 'app-confirm-dialog', { mobile: true, primary: dlg.getByRole('button', { name: 'Chạy', exact: true }), secondary: dlg.getByRole('button', { name: 'Không chạy' }) })
  // Giữ lời gọi lại để chụp hộp đang chạy (chữ báo bận, nút khoá).
  let release!: () => void
  const held = new Promise<void>((r) => { release = r })
  await page.route('**/rpc/apps/runWorkflow', async (route) => { await held; await route.continue() })
  await dlg.getByRole('button', { name: 'Chạy', exact: true }).click()
  await expect(dlg.getByRole('status')).toHaveText('Đang chạy quy trình, đợi kết quả (tối đa 30 giây)…')
  await expect(dlg.getByRole('button', { name: 'Đang chạy…' })).toBeDisabled()
  await shot(page, 'app-running', { mobile: true })
  release()
  await expect(dlg).toBeHidden({ timeout: 40_000 })
  await page.unroute('**/rpc/apps/runWorkflow')
  await expect(page.getByRole('status').filter({ hasText: `Đã gửi chạy "${WF}".` })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: `Đã gửi chạy "${WF}".` })).toBeInViewport()
  await expect(frame().locator('#kq')).toContainText('Đã gửi: ', { timeout: 40_000 })
  await expect(frame().locator('#kq')).toContainText('Đã nhận báo giá cho Nội thất An Cư', { timeout: 40_000 })
  await shot(page, 'app-sent')

  // Lần nữa (sau 2 giây): Không chạy → trang nhận TU_CHOI.
  await page.waitForTimeout(2100)
  await frame().getByRole('button', { name: 'Gửi báo giá' }).click()
  await expect(dialog()).toBeVisible()
  await dialog().getByRole('button', { name: 'Không chạy' }).click()
  await expect(dialog()).toBeHidden()
  await expect(frame().locator('#kq')).toHaveText('Không chạy: TU_CHOI')
  expect(bad, bad.join('\n')).toEqual([])
})
