import { mkdirSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, type Browser, type Locator, type Page, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// NC8b Trang App: bot đăng trang (publish_app), thẻ xem trước trong chat, khung xem trước sandbox ở trang chi tiết; bot xin công khai
// (request_public_app, needPassword), người duyệt đặt mật khẩu trên thẻ; người ngoài mở link: form mật khẩu, sai, đúng thì thấy trang
// có ảnh kèm, biểu đồ Chart.js và sơ đồ mermaid; đổi link; hết hạn (410); lượt xem chỉ đếm khi trả HTML công khai; ghim bản; nhúng.
// Kịch bản model giả ở global-setup.ts (scriptApps). Ảnh chụp để xem bằng mắt (không commit) ghi vào APP_PAGE_SHOTS nếu có.
const SHOTS = process.env.APP_PAGE_SHOTS
async function shot(p: Page, name: string) {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await p.screenshot({ path: `${SHOTS}/${name}.png` })
}
const PW = 'mat-khau-trang-47'
const TITLE = 'Doanh số tuần 47'

async function send(p: Page, text: string) {
  const box = p.getByLabel('Tin nhắn', { exact: true })
  await box.fill(text)
  await box.press('Enter')
}

/**
 * Bot mới ở mức "Chỉ việc rủi ro": ghi tệp và đăng trang riêng tư chạy luôn; có thẻ nào (trang đã công khai, mức chặt hơn) thì cho phép một lần
 * tới khi thấy thẻ xem trước.
 * Thẻ đăng trang ghi "<slug> · <tiêu đề>", không dán HTML.
 */
async function allowUntilPreview(p: Page, slug: string) {
  const preview = p.getByRole('group', { name: `Trang ${TITLE}` })
  const write = p.getByRole('article', { name: /muốn ghi tệp/ })
  const publish = p.getByRole('article', { name: /muốn đăng trang App/ })
  for (let i = 0; i < 4; i++) {
    await expect(write.or(publish).or(preview).first()).toBeVisible({ timeout: 30_000 })
    if (await preview.isVisible()) return
    if (await publish.isVisible()) {
      await expect(publish).toContainText(`${slug} · ${TITLE}`)
      await expect(publish).not.toContainText('<!doctype')
      await publish.getByRole('button', { name: 'Cho phép một lần' }).click()
      await expect(publish).toHaveCount(0, { timeout: 20_000 })
    } else {
      await write.getByRole('button', { name: 'Cho phép một lần' }).click()
      await expect(write).toHaveCount(0, { timeout: 20_000 })
    }
  }
}

/** Người ngoài (không cookie đăng nhập) mở link: form mật khẩu → nhập → trang. */
async function unlock(p: Page, url: string, password: string) {
  await p.goto(url)
  await expect(p.getByRole('heading', { name: TITLE })).toBeVisible()
  await p.getByLabel('Mật khẩu').fill(password)
  await p.getByRole('button', { name: 'Mở trang' }).click()
}

/** Lượt xem trên tab Chia sẻ (đọc lại từ máy chủ). */
async function viewsOnShare(p: Page, detailUrl: string): Promise<string> {
  await p.goto(`${detailUrl}/share`)
  const meta = p.locator('.app-blk .app-meta').first()
  await expect(meta).toContainText('lượt xem')
  return (await meta.textContent())!.trim()
}

async function publicUrl(p: Page, detailUrl: string): Promise<string> {
  await p.goto(`${detailUrl}/share`)
  const code = p.locator('.app-blk .app-url code').first()
  await expect(code).toContainText('/a/')
  return (await code.textContent())!.trim()
}

/** Canvas có điểm ảnh khác trong suốt: Chart.js đã vẽ. */
const canvasDrawn = (l: Locator) => l.evaluate((c: HTMLCanvasElement) => {
  const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
  for (let i = 3; i < d.length; i += 4) if (d[i] !== 0) return true
  return false
})

async function outsider(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: process.env.ARIS_E2E_WEB })
  return ctx.newPage()
}

let detailUrl = ''
type State = Awaited<ReturnType<ReturnType<Page['context']>['storageState']>>
let staffState: State | null = null
/** Nhân viên của test đầu (giữ cookie đăng nhập qua các test sau). */
async function staff(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: process.env.ARIS_E2E_WEB, storageState: staffState! })
  return ctx.newPage()
}

test.describe.configure({ mode: 'serial' })

test('bot đăng trang, xin công khai, người duyệt đặt mật khẩu, người ngoài mở link', async ({ page, browser }) => {
  test.setTimeout(240_000)
  await signUp(page, 'Ngọc Lan', 'lan@anphat-trang.vn')
  await onboard(page)

  // 1. Bot đăng trang: thẻ xem trước trong chat.
  await send(page, 'Làm trang doanh số tuần 47')
  await allowUntilPreview(page, 'doanh-so-tuan-47')
  const preview = page.getByRole('group', { name: `Trang ${TITLE}` })
  await expect(preview).toBeVisible({ timeout: 30_000 })
  await expect(preview).toContainText('Bản 1 · chỉ người trong space xem')
  await expect(page.locator('.transcript .msg-row.bot').last()).toContainText('Em đã làm trang Doanh số tuần 47', { timeout: 30_000 })

  // 2. Mở trang chi tiết: khung xem trước sandbox (không same-origin) vẽ được trang, ảnh kèm, biểu đồ, sơ đồ.
  await preview.getByRole('link', { name: 'Mở trang' }).click()
  await expect(page).toHaveURL(/\/app\/app-pages\/[0-9a-f-]+$/)
  detailUrl = page.url()
  staffState = await page.context().storageState()
  const iframe = page.locator(`iframe[title="Xem trước ${TITLE} v1"]`)
  await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-modals')
  const frame = page.frameLocator(`iframe[title="Xem trước ${TITLE} v1"]`)
  await expect(frame.getByRole('heading', { name: TITLE })).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => frame.locator('#logo').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(64)
  await expect.poll(() => canvasDrawn(frame.locator('#c'))).toBe(true)
  await expect(frame.locator('pre.mermaid svg')).toBeVisible({ timeout: 20_000 })
  // Trang sandbox không đọc được cookie hay localStorage của Aris (origin rỗng).
  expect(await frame.locator('body').evaluate(() => { try { return document.cookie } catch (e) { return `lỗi: ${(e as Error).name}` } })).toMatch(/^lỗi: SecurityError$|^$/)
  await shot(page, 'chi-tiet-phien-ban')

  // 3. Bot xin công khai có mật khẩu: thẻ duyệt, người duyệt tự đặt mật khẩu.
  await page.goto('/app')
  await send(page, 'Mở link công khai trang doanh số, có mật khẩu')
  const card = page.getByRole('article', { name: `Mở link công khai cho "${TITLE}"?` })
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card).toContainText('Bot đề nghị có')
  const approve = card.getByRole('button', { name: 'Duyệt và mở link' })
  await expect(approve).toBeDisabled()
  await card.getByLabel('Mật khẩu do anh đặt').fill(PW)
  await approve.click()
  await expect(card).toContainText('Đã duyệt, link công khai đã mở.', { timeout: 20_000 })
  await expect(page.locator('.transcript .msg-row.bot').last()).toContainText('chờ người duyệt', { timeout: 30_000 })

  // 4. Xem nội bộ không cộng lượt xem.
  expect(await viewsOnShare(page, detailUrl)).toMatch(/^0 lượt xem/)
  const url = await publicUrl(page, detailUrl)
  expect(url).toMatch(/^http:\/\/localhost:\d+\/a\/[A-Za-z0-9_-]{16,64}\/$/)
  await shot(page, 'chi-tiet-chia-se')

  // 5. Người ngoài: form mật khẩu; sai → báo; đúng → trang có ảnh kèm và biểu đồ.
  const o = await outsider(browser)
  await o.goto(url)
  await expect(o.getByText('Trang này cần mật khẩu.')).toBeVisible()
  await shot(o, 'form-mat-khau')
  await o.getByLabel('Mật khẩu').fill('sai-mat-khau-1')
  await o.getByRole('button', { name: 'Mở trang' }).click()
  await expect(o.getByRole('alert')).toHaveText('Mật khẩu chưa đúng.')
  await shot(o, 'form-mat-khau-sai')
  expect(await viewsOnShare(page, detailUrl)).toMatch(/^0 lượt xem/)
  await o.getByLabel('Mật khẩu').fill(PW)
  await o.getByRole('button', { name: 'Mở trang' }).click()
  await expect(o.getByRole('heading', { name: TITLE })).toBeVisible()
  await expect(o).toHaveURL(/\/a\/[A-Za-z0-9_-]+\/u\/[^/]+\/$/)
  await expect.poll(() => o.locator('#logo').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(64)
  await expect.poll(() => canvasDrawn(o.locator('#c'))).toBe(true)
  await expect(o.locator('pre.mermaid svg')).toBeVisible({ timeout: 20_000 })
  expect(await viewsOnShare(page, detailUrl)).toMatch(/^1 lượt xem/)

  // 6. Danh sách: "Công khai · mật khẩu", lượt xem 1.
  await page.goto('/app/app-pages')
  const row = page.getByRole('row', { name: new RegExp(TITLE) })
  await expect(row).toContainText('Công khai · mật khẩu')
  await expect(row.locator('.app-views .num')).toHaveText('1')
  await shot(page, 'danh-sach')

  // 7. Đổi link: link cũ 404, link mới (sau khi nhập lại mật khẩu) xem được.
  await page.goto(`${detailUrl}/share`)
  await page.getByRole('button', { name: 'Đổi link (link cũ ngừng chạy)' }).click()
  await page.getByRole('alertdialog', { name: 'Đổi link' }).getByRole('button', { name: 'Đổi link' }).click()
  await expect(page.locator('.app-blk .app-url code').first()).not.toHaveText(url)
  const url2 = (await page.locator('.app-blk .app-url code').first().textContent())!.trim()
  expect(url2).toMatch(/\/a\/[A-Za-z0-9_-]{16,64}\/$/)
  const old = await o.request.get(url)
  expect(old.status()).toBe(404)
  await o.goto(url)
  await expect(o.getByRole('heading', { name: 'Không tìm thấy trang' })).toBeVisible()
  await unlock(o, url2, PW)
  await expect(o.locator('h1')).toHaveText(TITLE)
  expect(await viewsOnShare(page, detailUrl)).toMatch(/^2 lượt xem/)

  // 8. Hạn dùng: máy chủ từ chối hạn đã qua; hạn vài giây tới rồi chờ qua thì link báo 410 "Link đã hết hạn".
  const pageId = new URL(detailUrl).pathname.split('/').at(-1)!
  const past = await page.request.post('/rpc/apps/setShare', { data: { json: { pageId, expiresAt: new Date(Date.now() - 60_000).toISOString() } } })
  expect(past.status()).toBe(400)
  expect(await past.text()).toContain('Hạn dùng đã qua')
  const soon = await page.request.post('/rpc/apps/setShare', { data: { json: { pageId, expiresAt: new Date(Date.now() + 3_000).toISOString() } } })
  expect(soon.ok()).toBe(true)
  await o.waitForTimeout(3_500)
  const gone = await o.request.get(url2)
  expect(gone.status()).toBe(410)
  await o.goto(url2)
  await expect(o.getByRole('heading', { name: 'Link đã hết hạn' })).toBeVisible()
  await shot(o, 'het-han')
  expect(await viewsOnShare(page, detailUrl)).toMatch(/^2 lượt xem/)
  await expect(page.locator('.app-blk').first()).toContainText('Đã hết hạn')
  await o.context().close()
})

test('ghim bản, bot viết bản mới, link vẫn hiện bản ghim; ghim bản mới thì link đổi', async ({ browser }) => {
  test.setTimeout(180_000)
  const page = await staff(browser)
  // Mở lại link: bỏ hạn và bỏ mật khẩu trên tab Chia sẻ.
  await page.goto(`${detailUrl}/share`)
  await page.getByRole('radio', { name: 'Không cần mật khẩu' }).check()
  await page.getByRole('radio', { name: 'Không hết hạn' }).check()
  await page.getByRole('button', { name: 'Lưu thay đổi' }).click()
  await expect(page.getByRole('status')).toHaveText('Đã lưu thay đổi.')
  const url = (await page.locator('.app-blk .app-url code').first().textContent())!.trim()

  // Ghim v1 trên tab Phiên bản: chọn v1, "Ghim bản v1 lên link"; v1 có nhãn "đang ghim".
  await page.goto(detailUrl)
  await page.getByRole('button', { name: /^v1, / }).click()
  await page.getByRole('button', { name: 'Ghim bản v1 lên link' }).click()
  await expect(page.getByRole('button', { name: /^v1, trên link, đang ghim/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Bỏ ghim' })).toBeVisible()

  // Bot viết bản 2: link vẫn hiện v1.
  await page.goto('/app')
  await send(page, 'Sửa trang doanh số thành bản 2')
  // Link đang ghim v1 nên bản mới chưa ra ngoài: mức "Chỉ việc rủi ro" không xin duyệt.
  await expect(page.locator('.transcript .msg-row.bot').last()).toContainText('Em đã đăng bản 2.', { timeout: 30_000 })
  const o = await outsider(browser)
  await o.goto(url)
  await expect(o.locator('h1')).toHaveText(TITLE)

  // Trang chi tiết: dải bản báo lệch, ghim v2 → link hiện bản 2.
  await page.goto(detailUrl)
  await expect(page.getByText('Link công khai đang hiện v1; bot vừa viết v2')).toBeVisible()
  await page.getByRole('button', { name: /^v2, / }).click()
  await page.getByRole('button', { name: 'Ghim bản v2 lên link' }).click()
  await expect(page.getByText('Link công khai đang hiện v2, bản mới nhất')).toBeVisible()
  await expect(page.getByRole('button', { name: /^v2, trên link, đang ghim/ })).toBeVisible()
  await o.goto(url)
  await expect(o.locator('h1')).toHaveText(`${TITLE} (bản 2)`)
  await o.context().close()
  await page.context().close()
})

/** Website thử trên 127.0.0.1 cổng ngẫu nhiên: trang có iframe trỏ link công khai. */
async function startHost(src: () => string): Promise<{ origin: string; close(): Promise<void> }> {
  const server: Server = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>Web khách</title><iframe title="Trang nhúng" src="${src()}" width="800" height="400"></iframe>`) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()) }) }
}

test('nhúng: website trong danh sách hiện được iframe, website ngoài danh sách thì không', async ({ browser }) => {
  test.setTimeout(120_000)
  let url = ''
  const allowed = await startHost(() => url)
  const other = await startHost(() => url)
  try {
    const page = await staff(browser)
    await page.goto(`${detailUrl}/share`)
    await page.getByLabel('Website được nhúng, mỗi dòng một địa chỉ').fill(allowed.origin)
    await page.getByRole('button', { name: 'Lưu thay đổi' }).click()
    await expect(page.getByRole('status')).toHaveText('Đã lưu thay đổi.')
    url = (await page.locator('.app-blk .app-url code').first().textContent())!.trim()

    const o = await outsider(browser)
    await o.goto(allowed.origin)
    await expect(o.frameLocator('iframe[title="Trang nhúng"]').locator('h1')).toHaveText(`${TITLE} (bản 2)`)
    // Website ngoài danh sách: CSP frame-ancestors chặn (khung chỉ còn trang lỗi của trình duyệt, không có nội dung trang).
    const ancestors: string[] = []
    o.on('console', (m) => { if (/frame-ancestors/i.test(m.text())) ancestors.push(m.text()) })
    await o.goto(other.origin)
    await expect.poll(() => ancestors.length, { timeout: 10_000 }).toBeGreaterThan(0)
    await expect(o.frameLocator('iframe[title="Trang nhúng"]').locator('h1', { hasText: TITLE })).toHaveCount(0)
    await o.context().close()
    await page.context().close()
  } finally { await allowed.close(); await other.close() }
})
