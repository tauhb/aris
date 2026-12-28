import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

/** Ảnh giao diện NC3 An toàn để so với bản vẽ (docs/design/nc3-an-toan). Kịch bản model giả ở global-setup.ts (scriptNc3). */
const SHOTS = resolve(import.meta.dirname, '../../docs/design/nc3-an-toan/sau')
const settings = (p: Page, s: string) => p.goto(`${new URL(p.url()).pathname}?settings=${s}`)
const THEMES = [['sang', 'light'], ['toi', 'dark']] as const

/** Chụp sáng, tối ở 1440 rồi ở 390×844; `ready` chạy lại sau mỗi lần đổi khung (cuộn tới đúng chỗ). Không tải lại trang. */
async function shoot(p: Page, name: string, ready: () => Promise<void> = async () => {}) {
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    await p.setViewportSize({ width: w, height: h })
    await p.waitForTimeout(400)
    await ready()
    for (const [theme, value] of THEMES) {
      await p.evaluate((v) => { document.documentElement.dataset.theme = v }, value)
      await p.waitForTimeout(400)
      await p.screenshot({ path: join(SHOTS, `${name}-${theme}-${w}.png`) })
    }
  }
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.waitForTimeout(300)
}

async function send(p: Page, text: string) {
  const box = p.getByLabel('Tin nhắn', { exact: true })
  await box.fill(text)
  await box.press('Enter')
}

test('NC3 An toàn: thẻ lưới chặn, khoá bị che, Mã 2 lớp ở Bí mật và thẻ xin bí mật, nhật ký duyệt', async ({ browser }) => {
  test.setTimeout(300_000)
  mkdirSync(SHOTS, { recursive: true })
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const a = await ctx.newPage()
  await signUp(a, 'Trần Minh Anh', 'nc3-an-toan@anphat.vn')
  await onboard(a)
  const chat = a.locator('.transcript')

  // Chế độ duyệt của bot: Không hỏi. Lưới chặn vẫn ra thẻ.
  await a.getByRole('button', { name: /^Chế độ duyệt: / }).click()
  const never = a.getByRole('radiogroup', { name: /^Chế độ duyệt của / }).getByRole('radio', { name: 'Không hỏi' })
  await never.click()
  await expect(never).toBeChecked()
  await expect(a.getByRole('button', { name: 'Chế độ duyệt: Không hỏi' })).toBeVisible()
  await a.getByRole('button', { name: /^Đóng ngăn của / }).click()

  // 2. Khoá trong tin của bot bị che trước khi lưu: tin chỉ có nhãn, DOM không còn khoá rõ.
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const key = 'ghp' + '_' + Array.from({ length: 36 }, (_, i) => abc[(i * 7) % 36]).join('')
  await send(a, 'Kiểm giúp anh tệp .env trong repo có lộ khoá nào không.')
  // Runtime lưu "[khoá bị che · 40 ký tự]"; web hiện nhãn đó thành chip có ổ khoá như bản vẽ.
  await expect(chat.locator('.md-masked', { hasText: 'khoá bị che · 40 ký tự' })).toBeVisible({ timeout: 30_000 })
  await expect(chat.getByText(/Anh nên thu hồi khoá này/)).toBeVisible()
  expect(await a.content()).not.toContain(key)
  await shoot(a, 'khoa-bi-che')

  // 1. Hai lệnh trúng lưới chặn: đỏ (nguy hiểm), vàng (không đọc hết). Không có "Luôn cho phép".
  // Runtime chạy lần lượt từng lời gọi trong một lượt: thẻ vàng chỉ hiện sau khi thẻ đỏ đã xong, nên chụp riêng từng thẻ.
  await send(a, 'Dọn máy chủ thử giúp anh: xoá dữ liệu Postgres cũ rồi build lại bản mới.')
  const red = a.getByRole('article').filter({ hasText: 'sudo rm -rf /var/lib/postgresql' })
  await expect(red).toBeVisible({ timeout: 30_000 })
  await expect(red.getByText('Lệnh nguy hiểm')).toBeVisible()
  await expect(red.locator('.apv-why.no')).toBeVisible()
  await expect(red.getByRole('button', { name: 'Luôn cho phép' })).toHaveCount(0)
  await shoot(a, 'the-luoi-do', () => red.evaluate((el) => el.scrollIntoView({ block: 'center' })))
  await red.getByRole('button', { name: 'Từ chối' }).click()
  await expect(chat.locator('.apv-done', { hasText: 'sudo rm -rf /var/lib/postgresql' })).toBeVisible({ timeout: 20_000 })
  const yellow = a.getByRole('article').filter({ hasText: 'rm -rf "$BUILD_DIR" && pnpm build' })
  await expect(yellow).toBeVisible({ timeout: 30_000 })
  await expect(yellow.getByText('Không đọc hết lệnh')).toBeVisible()
  await expect(yellow.locator('.apv-why.warn')).toBeVisible()
  await expect(yellow.getByRole('button', { name: 'Luôn cho phép' })).toHaveCount(0)
  await shoot(a, 'the-luoi-vang', () => yellow.evaluate((el) => el.scrollIntoView({ block: 'center' })))
  await yellow.getByRole('button', { name: 'Cho phép một lần' }).click()
  await expect(chat.locator('.apv-done', { hasText: 'pnpm build' })).toBeVisible({ timeout: 20_000 })
  await expect(chat.getByText('Em không xoá dữ liệu Postgres theo ý anh. Lệnh build đã gửi đi.')).toBeVisible({ timeout: 30_000 })

  // 4. Thẻ xin bí mật đăng nhập có trường Mã 2 lớp: dán khoá thì hiện mã xem trước.
  await send(a, 'Tạo release v2.4 trên GitHub giúp anh.')
  const sreq = a.getByRole('article', { name: /cần bí mật/ })
  await expect(sreq).toBeVisible({ timeout: 30_000 })
  await expect(sreq.getByText('https://github.com')).toBeVisible()
  await sreq.getByLabel('Tên đăng nhập').fill('minhanh-anphat')
  await sreq.getByLabel('Mật khẩu').fill(['mat', 'khau', 'gia', 'e2e'].join('-'))
  await sreq.getByLabel('Mã 2 lớp').fill('JBSWY3DPEHPK3PXP')
  await expect(sreq.locator('.totp')).toBeVisible()
  await expect(sreq.locator('.totp')).toContainText(/còn \d+ giây/)
  await shoot(a, 'xin-bi-mat', () => sreq.evaluate((el) => el.scrollIntoView({ block: 'center' })))
  await sreq.getByRole('button', { name: 'Không cung cấp' }).click()
  await expect(chat.getByText('Anh chưa cung cấp đăng nhập GitHub nên em chưa tạo release.')).toBeVisible({ timeout: 30_000 })

  // 3. Cài đặt › Bí mật: form thêm, trường thứ ba đổi sang Mã 2 lớp, mã xem trước; lưu xong dòng danh sách có "· 2 lớp".
  await settings(a, 'secrets')
  await a.getByRole('button', { name: 'Thêm bí mật' }).click()
  const form = a.getByRole('form', { name: 'Thêm bí mật' })
  await form.getByLabel('Tên', { exact: true }).fill('github/dang-nhap')
  await form.getByLabel('Kiểu').selectOption({ label: 'Đăng nhập website' })
  await form.getByLabel(/^Chỉ dùng cho/).fill('https://github.com')
  await form.getByLabel('Email', { exact: true }).fill('minhanh@anphat.vn')
  await form.getByLabel('Mật khẩu', { exact: true }).fill(['mat', 'khau', 'gia', 'e2e'].join('-'))
  await form.getByRole('button', { name: 'Thêm trường' }).click()
  await form.getByLabel('Loại trường 3').selectOption({ label: 'Mã 2 lớp' })
  await expect(form.getByLabel('Nhãn trường 3')).toHaveValue('Mã 2 lớp')
  await form.getByLabel('Khoá mã 2 lớp').fill('JBSWY3DPEHPK3PXP')
  await expect(form.locator('.totp')).toContainText(/còn \d+ giây/)
  await shoot(a, 'bi-mat-form', () => form.evaluate((el) => el.scrollIntoView({ block: 'start' })))
  await form.getByRole('button', { name: 'Lưu bí mật' }).click()
  await expect(form).toHaveCount(0)
  await expect(a.locator('.sc-box', { hasText: 'github/dang-nhap' }).getByText('Đăng nhập website · 2 lớp')).toBeVisible()
  await shoot(a, 'bi-mat-danh-sach')

  // 5. Cài đặt › Duyệt › Nhật ký: dòng lưới chặn, người từ chối và người duyệt.
  await settings(a, 'approvals')
  const log = a.getByRole('table', { name: 'Nhật ký duyệt' })
  await expect(log).toBeVisible()
  await expect(log.getByText('Trần Minh Anh từ chối')).toBeVisible()
  await expect(log.getByText('Trần Minh Anh duyệt')).toBeVisible()
  await shoot(a, 'nhat-ky', () => a.locator('#aps-log').evaluate((el) => el.scrollIntoView({ block: 'start' })))
  await ctx.close()
})
