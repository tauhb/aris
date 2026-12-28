import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import pg from 'pg'
import { onboard, signUp } from './helpers.ts'

// NC21a Trang Hôm nay: đề xuất của trợ lý có dẫn chứng thật, "Làm việc này" mở chat với nháp trong ô soạn, "Bỏ qua" ẩn thẻ.
// Job đêm không chạy trong e2e: test chèn thẳng assistant_suggestion/daily_report bằng URL chủ CSDL (ARIS_E2E_DB).
// Overview kiểm lại nguồn (spec mục 6), nên dẫn chứng trỏ tới một tin nhắn thật: tin đã gửi qua chat với bot Aris.
// Ảnh chụp để xem bằng mắt (không commit) ghi vào TODAY_SHOTS nếu có.
const SHOTS = process.env.TODAY_SHOTS

test('Hôm nay: thấy đề xuất có dẫn chứng, bấm Làm việc này mở chat có nháp, Bỏ qua ẩn thẻ', async ({ page }) => {
  const email = `minh-${Date.now()}@anphat.vn`
  await signUp(page, 'Minh Trần', email); await onboard(page)
  const box = page.getByLabel('Tin nhắn', { exact: true })
  const said = 'Nhớ gửi báo giá cho khách Hòa Phát, hẹn cuối tháng này chốt.'
  await box.fill(said); await box.press('Enter')

  const db = new pg.Client({ connectionString: process.env.ARIS_E2E_DB }); await db.connect()
  let ids: { orgId: string; spaceId: string; userId: string; botId: string; threadId: string; messageId: string }
  try {
    // Chờ tin của người vào CSDL rồi lần ngược: tin → thread (có bot, người) → org, space.
    const q = `select m.id as message_id, t.id as thread_id, t.bot_id, t.org_id, t.space_id, t.user_id
      from message m join thread t on t.id = m.thread_id join "user" u on u.id = t.user_id
      where u.email = $1 and m.role = 'user' and t.bot_id is not null order by m.created_at limit 1`
    await expect.poll(async () => (await db.query(q, [email])).rowCount, { timeout: 20_000 }).toBe(1)
    const r = (await db.query(q, [email])).rows[0]
    ids = { orgId: r.org_id, spaceId: r.space_id, userId: r.user_id, botId: r.bot_id, threadId: r.thread_id, messageId: r.message_id }
    const { orgId, spaceId, userId, botId } = ids
    await db.query(`insert into org_policy (org_id, proactive_enabled) values ($1, true) on conflict (org_id) do update set proactive_enabled = true`, [orgId])
    const sugg = `insert into assistant_suggestion (org_id, space_id, user_id, bot_id, title, draft, evidence, night, dedupe_key)
      values ($1, $2, $3, $4, $5, $6, $7::jsonb, current_date, $8)`
    const ev = JSON.stringify([{ kind: 'message', sourceId: ids.messageId, quote: 'hẹn cuối tháng' }])
    await db.query(sugg, [orgId, spaceId, userId, botId, 'Soạn lời nhắc khách Hòa Phát', 'Soạn giúp mình lời nhắc khách Hòa Phát chốt đơn trước cuối tháng.', ev, 'e2e-1'])
    await db.query(sugg, [orgId, spaceId, userId, botId, 'Gửi báo giá', 'Gửi báo giá mới cho khách Hòa Phát.', ev, 'e2e-2'])
    const body = {
      runs: [{ botId, botName: 'Aris', runs: 4, failed: 0 }],
      routines: { runs: 1, failed: 0, failedList: [] },
      cost: { usd: 0.42, limitUsd: 20, share: 0.021 },
      waiting: { cards: 0, suggestions: 2, staleWork: 0 },
      highlights: [{ text: 'Đối soát 6 đơn tháng 10', botId, threadId: ids.threadId, runId: 'run-e2e', minutesSaved: 25, why: 'Việc lặp tay 6 đơn' }],
    }
    await db.query(`insert into daily_report (org_id, user_id, day, body) values ($1, $2, current_date - 1, $3::jsonb)`, [orgId, userId, JSON.stringify(body)])
  } finally { await db.end() }

  await page.goto('/app/today')
  await expect(page.getByRole('heading', { name: 'Hôm nay' })).toBeVisible()
  await expect(page.getByText('AI ước lượng').first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Soạn lời nhắc khách Hòa Phát' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Gửi báo giá' })).toBeVisible()
  await page.getByRole('button', { name: /dẫn chứng/ }).first().click()
  await expect(page.locator('blockquote').first()).toContainText('hẹn cuối tháng')
  if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/hom-nay.png`, fullPage: true }) }

  // Làm việc này: nhận đề xuất rồi mở chat của bot với nháp trong ô soạn. Thẻ nào lên đầu thì lấy tiêu đề của thẻ đó.
  const first = page.locator('article.today-sug').first()
  const title = (await first.getByRole('heading').textContent())!
  await first.getByRole('button', { name: 'Làm việc này' }).click()
  await expect(page).toHaveURL(/\/app\/[^/]+$/)
  await expect(page.getByLabel('Tin nhắn', { exact: true })).toHaveValue(/Soạn giúp|Gửi báo giá/)

  // Thẻ đã nhận không còn ở danh sách mở; bỏ qua thẻ còn lại, chọn "Sai".
  await page.goto('/app/today')
  await expect(page.getByRole('heading', { name: title })).toHaveCount(0)
  const other = page.locator('article.today-sug').first()
  const otherTitle = (await other.getByRole('heading').textContent())!
  await other.getByRole('button', { name: 'Bỏ qua', exact: true }).click()
  await page.getByRole('button', { name: 'Sai' }).click()
  await page.getByRole('button', { name: 'Bỏ qua đề xuất' }).click()
  await expect(page.getByRole('heading', { name: otherTitle })).toHaveCount(0)
})

const PROMISE_SHOTS = process.env.PROMISE_SHOTS

test('Hôm nay: bot trễ hẹn thì hiện "Bot còn nợ bạn", người khác không thấy, bấm Xong là mất', async ({ page, browser }) => {
  const email = `no-${Date.now()}@anphat.vn`
  await signUp(page, 'Lan Phạm', email); await onboard(page)
  const box = page.getByLabel('Tin nhắn', { exact: true })
  await box.fill('HEN_BAO_GIA: chiều gửi báo giá cho chị Mai nhé'); await box.press('Enter')

  const db = new pg.Client({ connectionString: process.env.ARIS_E2E_DB }); await db.connect()
  try {
    // Chờ bot ghi việc, rồi giả lúc bộ quét đã báo người: hạn đã qua, đã đánh dấu báo.
    const q = `select w.id from open_work w join "user" u on u.id = w.user_id where u.email = $1 and w.due_at is not null`
    await expect.poll(async () => (await db.query(q, [email])).rowCount, { timeout: 30_000 }).toBe(1)
    const id = (await db.query(q, [email])).rows[0].id
    await db.query(`update open_work set due_at = now() - interval '2 days', notified_at = now() where id = $1`, [id])
  } finally { await db.end() }

  const other = await browser.newContext()
  try {
    const p2 = await other.newPage()
    await signUp(p2, 'Bình Lê', `binh-${Date.now()}@anphat.vn`); await onboard(p2)
    await p2.goto('/app/today')
    await expect(p2.getByRole('heading', { name: 'Hôm nay' })).toBeVisible()
    await expect(p2.getByRole('region', { name: 'Bot còn nợ bạn' })).toHaveCount(0)
  } finally { await other.close() }

  await page.goto('/app/today')
  const owed = page.getByRole('region', { name: 'Bot còn nợ bạn' })
  await expect(owed.getByText('Gửi báo giá cho chị Mai')).toBeVisible()
  await expect(owed.getByText(/^trễ từ /)).toBeVisible()
  if (PROMISE_SHOTS) {
    mkdirSync(PROMISE_SHOTS, { recursive: true })
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      for (const scheme of ['light', 'dark'] as const) {
        await page.setViewportSize({ width, height }); await page.emulateMedia({ colorScheme: scheme })
        await page.screenshot({ path: `${PROMISE_SHOTS}/today-owed-${width}-${scheme}.png` })
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 }); await page.emulateMedia({ colorScheme: 'light' })
  }
  await owed.getByRole('button', { name: 'Xong: Gửi báo giá cho chị Mai' }).click()
  await expect(page.getByRole('region', { name: 'Bot còn nợ bạn' })).toHaveCount(0)
})
