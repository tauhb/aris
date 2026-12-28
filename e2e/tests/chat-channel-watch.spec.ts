import { expect, type Page, test } from '@playwright/test'
import pg from 'pg'
import { onboard, signUp } from './helpers.ts'

// NC21b: Theo dõi của tôi (lượt Theo dõi báo mục gấp) và Kênh chat cho nhân viên (nối Telegram bằng mã 6 số, nhận thông báo qua chat).
// Model giả và Telegram giả ở global-setup.ts. Scheduler không chờ giờ hẹn: test ép tới hạn bằng URL chủ CSDL (ARIS_E2E_DB).
const TG = () => process.env.ARIS_E2E_TG_URL!
const ctl = async (op: string, body: unknown = {}) => (await fetch(`${TG()}/_ctl/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
const sentTexts = async () => ((await ctl('sent')) as Array<{ chatId: string; text?: string }>)
const settings = (p: Page, s: string) => p.goto(`${new URL(p.url()).pathname}?settings=${s}`)

async function owner<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: process.env.ARIS_E2E_DB }); await db.connect()
  try { return await fn(db) } finally { await db.end() }
}

test('Theo dõi: tạo Theo dõi, tới hạn thì bot báo mục gấp lên trang Hôm nay', async ({ page }) => {
  test.setTimeout(240_000)
  const email = `theo-doi-${Date.now()}@anphat.vn`
  await signUp(page, 'Minh Trần', email); await onboard(page)

  // Người có Gmail nối (kết nối giả, trạng thái ok): Theo dõi chỉ cần kết nối còn dùng được, model giả không gọi Gmail thật.
  const ids = await owner(async (db) => {
    const r = (await db.query(`select b.id as bot_id, b.org_id, u.id as user_id from bot b join "user" u on u.id = b.owner_id where u.email = $1 limit 1`, [email])).rows[0]
    const c = (await db.query(`insert into connector (org_id, kind, label, created_by) values ($1, 'google_gmail', 'Gmail', $2) returning id`, [r.org_id, r.user_id])).rows[0]
    await db.query(`insert into connection (org_id, connector_id, user_id, account_label, status) values ($1, $2, $3, $4, 'ok')`, [r.org_id, c.id, r.user_id, email])
    return { botId: r.bot_id as string, userId: r.user_id as string }
  })

  await page.goto('/app/today')
  await expect(page.getByRole('heading', { name: 'Hôm nay' })).toBeVisible()
  await page.getByRole('button', { name: 'Thêm theo dõi' }).click()
  await page.getByLabel('Canh gì?').fill('mail có chữ hợp đồng')
  await page.getByRole('radio', { name: 'Mỗi giờ' }).click()
  await page.getByRole('button', { name: 'Lưu' }).click()
  await expect(page.getByText('mail có chữ hợp đồng')).toBeVisible()

  // Ép tới hạn; scheduler của runtime nhận lượt, model giả gọi watch_report urgent.
  await expect.poll(async () => owner(async (db) => (await db.query(`update routine set next_run_at = now() where kind = 'watch_account' and user_id = $1 and enabled returning id`, [ids.userId])).rowCount), { timeout: 10_000 }).toBe(1)
  // Trang tải dữ liệu sau khi mở: mỗi lần thử mở lại trang và chờ mục hiện tối đa 8 giây.
  const found = page.locator('.watch-items').getByText('Khách Hòa Phát gửi hợp đồng cần ký')
  await expect(async () => {
    await page.goto('/app/today')
    await expect(found).toBeVisible({ timeout: 8000 })
  }).toPass({ timeout: 90_000 })
  await expect(page.locator('.watch-items .today-pill', { hasText: 'Gấp' })).toBeVisible()
})

test('Kênh chat: bật Thành viên cho Telegram, lấy mã, nối bằng mã, nhận thông báo qua chat', async ({ page }) => {
  test.setTimeout(240_000)
  const email = `kenh-chat-${Date.now()}@anphat.vn`
  await signUp(page, 'Lan Phạm', email); await onboard(page)

  // Quản trị nối Telegram rồi chuyển sang "Thành viên công ty".
  await settings(page, 'channels')
  await page.getByRole('button', { name: 'Nối kênh' }).click()
  await page.getByRole('menuitem', { name: /Telegram/ }).click()
  const dlg = page.getByRole('dialog', { name: 'Nối Telegram' })
  await dlg.getByLabel('Token từ BotFather').fill(process.env.ARIS_E2E_TG_TOKEN!)
  await dlg.getByRole('button', { name: 'Kiểm và nối' }).click()
  await expect(page.getByRole('heading', { name: 'Shop An Phát' })).toBeVisible()
  await page.getByRole('button', { name: 'Thành viên công ty' }).click()
  await page.getByRole('alertdialog', { name: 'Bật chế độ Thành viên?' }).getByRole('button', { name: 'Bật' }).click()
  await expect(page.getByRole('button', { name: 'Thành viên công ty' })).toHaveAttribute('aria-pressed', 'true')

  // Nhân viên lấy mã ở Cài đặt → Thông báo.
  await settings(page, 'notifications')
  await expect(page.getByText('Kênh chat của bạn')).toBeVisible()
  await page.getByRole('button', { name: 'Lấy mã' }).click()
  const code = (await page.locator('.cl-code-num').textContent())!.trim()
  expect(code).toMatch(/^\d{6}$/)

  // Telegram giả gửi mã từ một user id: bot trả lời đã nối.
  const tgUser = 880_001
  await ctl('dm', { chatId: tgUser, name: 'Lan', text: code })
  await expect.poll(async () => (await sentTexts()).some((s) => s.chatId === String(tgUser) && s.text === 'Đã nối với tài khoản Aris của Lan Phạm.'), { timeout: 30_000 }).toBe(true)
  await expect(page.getByText('Đã nối', { exact: true })).toBeVisible({ timeout: 15_000 })

  // Thông báo today.briefing (mặc định đi kênh chat) được worker thông báo đưa vào outbox rồi OutboxWorker gửi qua Telegram.
  await owner(async (db) => {
    const u = (await db.query(`select u.id as user_id, m.organization_id as org_id from "user" u join member m on m.user_id = u.id where u.email = $1 limit 1`, [email])).rows[0]
    await db.query(`insert into org_feature (org_id, key, enabled) values ($1, 'customer_care', true) on conflict (org_id, key) do update set enabled = true`, [u.org_id])
    const n = (await db.query(`insert into notification (org_id, user_id, dedupe_key, type, severity, title, body, link) values ($1, $2, 'e2e-briefing', 'today.briefing', 'info', 'Hôm nay của bạn', '2 việc cần bạn · 1 đề xuất mới', '/app/today') returning id`, [u.org_id, u.user_id])).rows[0]
    await db.query(`insert into notification_delivery (org_id, notification_id, channel, digest, next_at) values ($1, $2, 'chat', false, now())`, [u.org_id, n.id])
  })
  await expect.poll(async () => (await sentTexts()).some((s) => s.chatId === String(tgUser) && (s.text ?? '').includes('Hôm nay của bạn')), { timeout: 60_000 }).toBe(true)
})
