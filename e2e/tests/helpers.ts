import { readFileSync } from 'node:fs'
import { type BrowserContext, expect, type Page } from '@playwright/test'

export const MOCK = () => process.env.ARIS_E2E_MOCK!
export const pw = 'mat-khau-dai-123'

/** `url`: liên kết mời, khi người đăng ký vào bằng liên kết của quản trị. */
export async function signUp(page: Page, name: string, email: string, url = '/sign-up') {
  await page.goto(url)
  await page.getByLabel('Tên của bạn').fill(name)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Mật khẩu').fill(pw)
  await page.getByRole('button', { name: 'Tạo tài khoản' }).click()
}

export async function onboard(page: Page) {
  await expect(page.getByRole('heading', { name: 'Chào mừng đến với aris' })).toBeVisible()
  await page.getByRole('button', { name: 'Công việc' }).click()
  await page.getByRole('button', { name: '2–10' }).click()
  await page.getByLabel('Muốn giao việc gì trước?').fill('Chăm sóc khách hàng')
  await page.getByRole('button', { name: 'Tiếp tục' }).click()
  await page.getByRole('button', { name: /^Hãng khác/ }).click()
  await page.getByRole('button', { name: /^Server tương thích OpenAI/ }).click()
  await page.getByLabel('URL').fill(MOCK())
  await page.getByLabel('Tên model').fill('mock-a')
  await page.getByLabel('Khoá API').fill('sk-e2e')
  await page.getByRole('button', { name: 'Kết nối và bắt đầu' }).click()
  await expect(page.getByRole('heading', { name: 'Chọn model cho Aris' })).toBeVisible()
  await page.getByRole('button', { name: 'Bắt đầu' }).click()
  await expect(page.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
}

/** Mã đăng nhập mới nhất gửi tới email, đọc từ outbox của stack dev. */
/** Thư mã đăng nhập (apps/api/src/auth.ts). Outbox ghi chung cả thư thông báo kênh khách, nên lọc theo tiêu đề. */
const OTP_SUBJECT = 'Mã đăng nhập aris'
function otpMails(email: string): Array<{ to: string; subject: string; text: string }> {
  const raw = readFileSync(process.env.ARIS_E2E_OUTBOX!, 'utf8').trim()
  return (raw ? raw.split('\n') : []).map((l) => JSON.parse(l) as { to: string; subject: string; text: string }).filter((m) => m.to === email && m.subject === OTP_SUBJECT)
}

export function mailCount(email: string): number {
  return otpMails(email).length
}

export function lastOtp(email: string, after = 0): string {
  const mail = otpMails(email).slice(after).at(-1)
  if (!mail) throw new Error(`chưa có thư mã đăng nhập gửi tới ${email}`)
  return /\b(\d{6})\b/.exec(mail.text)![1]
}

/** Chờ thư chứa mã tới (Better Auth gửi mã không chặn response). */
export async function waitOtp(email: string, after = 0, ms = 10_000): Promise<string> {
  const t0 = Date.now()
  for (;;) {
    try { return lastOtp(email, after) } catch (e) { if (Date.now() - t0 > ms) throw e }
    await new Promise((r) => setTimeout(r, 200))
  }
}

/**
 * Mời một người từ trang quản trị (/admin/members; Cài đặt không còn mục Thành viên).
 * Mời xong quay lại trang đang mở trước đó (`back`), trừ khi `back` là false.
 */
export async function inviteMember(page: Page, email: string, opts: { role?: 'member' | 'admin'; back?: boolean } = {}) {
  const before = page.url()
  await page.goto('/admin/members')
  await page.getByRole('button', { name: 'Mời thành viên' }).click()
  const dlg = page.getByRole('dialog', { name: 'Mời thành viên' })
  await dlg.getByLabel('Email').fill(email)
  if (opts.role === 'admin') await dlg.getByLabel('Vai trò').selectOption('admin')
  await dlg.getByRole('button', { name: 'Mời', exact: true }).click()
  // Hộp mời hiện liên kết một lần (không gửi thư); người được mời đăng ký đúng email là vào công ty.
  await expect(dlg.getByLabel('Liên kết mời')).toHaveValue(/^https?:\/\//)
  await dlg.getByRole('button', { name: 'Đóng', exact: true }).click()
  await expect(dlg).toBeHidden()
  if (opts.back !== false) await page.goto(before)
}

/** GĐ 7A: đổi giao diện qua menu tài khoản (nút sáng/tối ở hàng logo đã bỏ). Đã đúng giao diện thì đóng menu. */
export async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.getByRole('button', { name: /^Tài khoản/ }).click()
  const item = page.getByRole('menu', { name: 'Tài khoản' }).getByRole('menuitem', { name: theme === 'light' ? 'Giao diện sáng' : 'Giao diện tối' })
  if (await item.count()) await item.click()
  else await page.keyboard.press('Escape')
}

/** Bot mới ở mức "Chỉ việc rủi ro"; test cần thẻ cho việc ghi thường thì đặt bot về "Hỏi" (quyền owner hoặc quản trị). */
export async function setAskMode(page: Page, bot: string) {
  await page.getByRole('button', { name: /^Chế độ duyệt:/ }).click()
  await page.getByRole('radiogroup', { name: `Chế độ duyệt của ${bot}` }).getByRole('radio', { name: 'Hỏi', exact: true }).click() // ô đổi sau khi máy chủ lưu xong, check() không chờ được
  await expect(page.getByRole('button', { name: 'Chế độ duyệt: Hỏi' })).toBeVisible()
  await page.getByRole('button', { name: `Đóng ngăn của ${bot}` }).click()
}

/**
 * Trang đăng nhập Google và trang nối của Composio là địa chỉ ngoài: đăng ký mã với máy giả qua ARIS_E2E_CTRL rồi chuyển về trang trả về của
 * aris như nhà cung cấp thật. `email()` là tài khoản của lần nối. Playwright không chặn được request sinh ra từ chuyển hướng, nên lần nối đi
 * qua `/api/connect/start` thì chặn ngay request đó: vẫn gọi API thật, chỉ đổi địa chỉ nó chuyển tới; API báo lỗi thì giữ nguyên trả lời.
 */
export async function fakeProviders(ctx: BrowserContext, email: () => string) {
  const ctrl = async (path: string, q: Record<string, string>) => (await fetch(`${process.env.ARIS_E2E_CTRL}${path}?${new URLSearchParams(q)}`)).text()
  const composio = /^https:\/\/api\.test\.vn:\d+\/link\/lt_([^/?]+)/
  const finishComposio = (url: string) => ctrl('/composio', { account: composio.exec(url)![1]!, email: email() })
  let n = 0
  await ctx.route(composio, async (route) => route.fulfill({ status: 302, headers: { location: await finishComposio(route.request().url()) } }))
  await ctx.route(/\/api\/connect\/start\?/, async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const to = response.headers().location
    if (!to) return route.fulfill({ response })
    let back: string
    if (composio.test(to)) back = await finishComposio(to)
    else {
      const u = new URL(to)
      if (u.hostname !== 'accounts.e2e.test') throw new Error(`Chưa giả lập trang đăng nhập ${u.origin}`)
      const code = `ma-${Date.now()}-${++n}`
      await ctrl('/google', { code, challenge: u.searchParams.get('code_challenge') ?? '', email: email() })
      back = `${u.searchParams.get('redirect_uri')}?${new URLSearchParams({ state: u.searchParams.get('state') ?? '', code })}`
    }
    await route.fulfill({ response, headers: { ...response.headers(), location: back } })
  })
}
