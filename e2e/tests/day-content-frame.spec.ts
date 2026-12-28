import { readFileSync } from 'node:fs'
import { expect, type Locator, type Page, test } from '@playwright/test'
import pg from 'pg'
import { type Bag, capture, newBag, PHONE, setHelperModel, start, verdict } from './frame-audit.ts'
import { setAskMode } from './helpers.ts'

// Bước 3 đợt 2, việc trong ngày và nội dung: Hôm nay, Chờ bạn, Thông báo, Lịch việc, Memory, Skills, Kho kiến thức, Trang App.
// ARIS_E2E_SHOTS=<thư mục> thì chụp 1440x900 và 390x844, sáng và tối. Đo thì luôn chạy. Ở 390, màn danh sách và màn chi tiết là hai cảnh.
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000, viewport: { width: 1440, height: 900 } })

const BOXES = '.pg-body, .pg-main, .pg-col, .nt-drawer, .rt-body, [role=dialog], [role=alertdialog]'
/** Vùng đo vùng bấm của một trang; đang mở ngăn hay hộp thoại thì chỉ đo vùng đó (phần bị che không bấm tới). */
const PAGE = '.pg-main, .pg-col, .tabbar'
const DIALOG = '[role=dialog], [role=alertdialog]'
const DESKTOP = [1440, 900] as const

const shot = (p: Page, bag: Bag, name: string, focus?: Locator, roots = PAGE) => capture(p, bag, name, { focus, roots, boxes: BOXES })

/** Màn danh sách của điện thoại: máy tính tự mở mục đầu, nên chỉ đo và chụp ở 390. */
async function listScreen(p: Page, bag: Bag, name: string, path: string, title: string) {
  await p.setViewportSize({ width: 390, height: 844 })
  await p.goto(path)
  await expect(p.getByRole('heading', { level: 1, name: title })).toBeVisible()
  await capture(p, bag, name, { roots: PAGE, boxes: BOXES, sizes: [PHONE] })
}

/** Hộp tạo mở từ màn danh sách của điện thoại phải hiện được. Đo mềm: hỏng thì bài vẫn đi tiếp. */
async function phoneDialog(p: Page, bag: Bag, name: string, path: string, button: string) {
  await p.setViewportSize({ width: 390, height: 844 })
  await p.goto(path)
  await p.getByRole('button', { name: button }).first().click()
  const dialog = p.getByRole('dialog')
  await expect.soft(dialog, `${name}: bấm "${button}" ở màn danh sách 390 phải mở hộp`).toBeVisible({ timeout: 5_000 })
  if (await dialog.isVisible()) await capture(p, bag, name, { roots: DIALOG, boxes: BOXES, sizes: [PHONE] })
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.goto(path)
}

/** Bài hỏng giữa chừng vẫn báo lỗi đo của các cảnh đã qua. */
async function scenes(run: (bag: Bag) => Promise<void>) {
  const bag = newBag()
  try { await run(bag) } finally { verdict(bag) }
}

async function send(p: Page, text: string) {
  const box = p.getByLabel('Tin nhắn', { exact: true })
  await box.fill(text)
  await box.press('Enter')
}

const h1 = (p: Page, name: string) => p.getByRole('heading', { level: 1, name })

test('Hôm nay, Chờ bạn, Thông báo: trống rồi có việc', async ({ page: p }) => {
  test.setTimeout(420_000)
  await scenes(async (bag) => {
    await start(p, 'Minh Anh', 'day@anphat.vn')
    const botUrl = p.url()
    const drawer = p.getByRole('region', { name: 'Thông báo', exact: true })
    const openNotices = async () => {
      await p.getByRole('button', { name: /^Thông báo(, \d+ chưa đọc)?$/ }).click()
      await expect(drawer).toBeVisible()
    }

    await p.goto('/app/today')
    await expect(p.getByRole('heading', { name: 'Không có gì cần bạn' })).toBeVisible()
    await shot(p, bag, 'hom-nay-trong')
    await p.goto('/app/waiting')
    await expect(p.getByRole('heading', { name: 'Không có gì đang chờ bạn' })).toBeVisible()
    await shot(p, bag, 'cho-ban-trong')
    await openNotices()
    await expect(drawer.getByText('Chưa có thông báo nào')).toBeVisible()
    await shot(p, bag, 'thong-bao-trong', drawer, '.nt-drawer')

    // Việc có hạn (giả đã trễ), đề xuất và báo cáo hôm qua (job đêm không chạy trong e2e), thông báo: chèn như today.spec.ts.
    await p.goto(botUrl)
    await send(p, 'HEN_BAO_GIA: chiều gửi báo giá cho chị Mai nhé')
    await expect(p.locator('.transcript').getByText('Em ghi lịch hẹn rồi ạ.')).toBeVisible({ timeout: 60_000 })
    const db = new pg.Client({ connectionString: process.env.ARIS_E2E_DB }); await db.connect()
    try {
      const botId = new URL(botUrl).pathname.split('/').at(-1)!
      const q = `select m.id as message_id, t.id as thread_id, t.bot_id, t.org_id, t.space_id, t.user_id
        from message m join thread t on t.id = m.thread_id where t.bot_id = $1 and m.role = 'user' order by m.created_at limit 1`
      const r = (await db.query(q, [botId])).rows[0]
      await db.query(`update open_work set due_at = now() - interval '2 days', notified_at = now() where user_id = $1 and due_at is not null`, [r.user_id])
      await db.query(`insert into org_policy (org_id, proactive_enabled) values ($1, true) on conflict (org_id) do update set proactive_enabled = true`, [r.org_id])
      const ev = JSON.stringify([{ kind: 'message', sourceId: r.message_id, quote: 'gửi báo giá' }])
      for (const [title, draft, key] of [['Soạn lời nhắc khách Hòa Phát', 'Soạn giúp mình lời nhắc khách Hòa Phát chốt đơn trước cuối tháng.', 'd2-1'], ['Lập bảng công nợ tháng 11', 'Lập giúp mình bảng công nợ tháng 11 theo nhà cung cấp.', 'd2-2']]) {
        await db.query(`insert into assistant_suggestion (org_id, space_id, user_id, bot_id, title, draft, evidence, night, dedupe_key)
          values ($1, $2, $3, $4, $5, $6, $7::jsonb, current_date, $8)`, [r.org_id, r.space_id, r.user_id, r.bot_id, title, draft, ev, key])
      }
      const report = {
        runs: [{ botId: r.bot_id, botName: 'Aris', runs: 4, failed: 1 }], routines: { runs: 2, failed: 0, failedList: [] },
        cost: { usd: 0.42, limitUsd: 20, share: 0.021 }, waiting: { cards: 1, suggestions: 2, staleWork: 0 },
        highlights: [{ text: 'Đối soát 6 đơn tháng 10 của khách Hòa Phát và An Cư', botId: r.bot_id, threadId: r.thread_id, runId: 'run-d2', minutesSaved: 25, why: 'Việc lặp tay 6 đơn' }],
      }
      await db.query(`insert into daily_report (org_id, user_id, day, body) values ($1, $2, current_date - 1, $3::jsonb)`, [r.org_id, r.user_id, JSON.stringify(report)])
      const notice = `insert into notification (org_id, user_id, type, severity, title, body, link, actions, dedupe_key, read_at, resolved_at)
        values ($1, $2, $3, $4, $5, $6, '/app/waiting', $7::jsonb, $8, $9, $10)`
      const action = JSON.stringify([{ id: 'open', label: 'Mở việc', link: '/app/waiting' }])
      await db.query(notice, [r.org_id, r.user_id, 'budget.exceeded', 'warning', 'Ngân sách tháng đã dùng 90%', 'Còn khoảng 2 USD cho tới hết tháng. Vào Ngân sách để nâng hạn mức.', action, 'd2-a', null, null])
      await db.query(notice, [r.org_id, r.user_id, 'budget.exceeded', 'info', 'Aris đã xong việc đối soát công nợ tháng 10 cho chị Hạnh bên Nội thất An Cư', 'Kết quả nằm trong chat.', '[]', 'd2-b', null, null])
      await db.query(notice, [r.org_id, r.user_id, 'budget.exceeded', 'info', 'Lịch việc buổi sáng đã chạy lại', 'Lần chạy trước bị lỗi mạng.', '[]', 'd2-c', new Date(), new Date()])
    } finally { await db.end() }

    // Thẻ duyệt để chờ, không bấm.
    await setAskMode(p, 'Aris')
    await send(p, 'Gửi báo giá cho chị Hạnh')
    await expect(p.locator('.transcript').getByRole('button', { name: 'Cho phép một lần' })).toBeVisible({ timeout: 60_000 })

    await p.goto('/app/today')
    const owed = p.getByRole('region', { name: 'Bot còn nợ bạn' })
    await expect(owed).toBeVisible()
    await expect(p.getByRole('heading', { name: 'Soạn lời nhắc khách Hòa Phát' })).toBeVisible()
    await expect(p.getByRole('button', { name: 'Cho phép một lần' })).toBeVisible()
    await shot(p, bag, 'hom-nay-co-viec')
    await shot(p, bag, 'hom-nay-bot-con-no', owed)
    await shot(p, bag, 'hom-nay-de-xuat', p.getByRole('region', { name: 'Đề xuất' }))
    await p.goto('/app/waiting')
    await expect(p.getByRole('button', { name: 'Cho phép một lần' })).toBeVisible()
    await shot(p, bag, 'cho-ban-co-the')
    await openNotices()
    await expect(drawer.getByText('Ngân sách tháng đã dùng 90%')).toBeVisible()
    await shot(p, bag, 'thong-bao-co-muc', drawer, '.nt-drawer')
  })
})

test('Lịch việc: trống, hộp tạo, chi tiết, đang sửa, xác nhận xoá, danh sách', async ({ page: p }) => {
  test.setTimeout(300_000)
  await scenes(async (bag) => {
    await start(p, 'Thu Trang', 'routine@anphat.vn')
    await p.goto('/app/routines')
    await expect(p.getByText(/^Chưa có lịch việc nào/)).toBeVisible()
    await shot(p, bag, 'lich-trong')
    const editor = p.getByRole('dialog')
    const create = async (name: string, what: string) => {
      await p.getByRole('button', { name: 'Lịch việc mới' }).first().click()
      await editor.getByLabel('Tên', { exact: true }).fill(name)
      await editor.getByLabel('Aris sẽ làm gì').fill(what)
    }
    await phoneDialog(p, bag, 'lich-hop-tao-390', '/app/routines', 'Lịch việc mới')
    await create('Tóm tắt tin buổi sáng', 'Mỗi sáng đọc hộp thư và tóm tắt những việc cần làm trong ngày, kèm hạn của từng việc.')
    await capture(p, bag, 'lich-hop-tao', { roots: DIALOG, boxes: BOXES, sizes: [DESKTOP] })
    await editor.getByRole('button', { name: 'Lưu', exact: true }).click()
    await expect(editor).toHaveCount(0)
    await create('Nhắc công nợ cuối tuần', 'Lập danh sách khách còn nợ quá hạn.')
    await editor.getByRole('button', { name: 'Lưu', exact: true }).click()
    await expect(editor).toHaveCount(0)
    await expect(p).toHaveURL(/\/app\/routines\/.+/)
    await expect(p.getByRole('heading', { name: 'Lịch sử chạy' })).toBeVisible()
    await shot(p, bag, 'lich-chi-tiet')
    await p.getByRole('button', { name: 'Sửa', exact: true }).click()
    await expect(editor.getByLabel('Tên', { exact: true })).toBeVisible()
    await shot(p, bag, 'lich-dang-sua', undefined, DIALOG)
    await editor.getByRole('button', { name: 'Xoá', exact: true }).click()
    const confirm = p.getByRole('alertdialog')
    await expect(confirm).toBeVisible()
    await shot(p, bag, 'lich-xac-nhan-xoa', confirm, '[role=alertdialog]')
    await listScreen(p, bag, 'lich-danh-sach', '/app/routines', 'Lịch việc')
  })
})

test('Memory: sổ trống, sổ có mục, đang sửa, danh sách', async ({ page: p }) => {
  test.setTimeout(240_000)
  await scenes(async (bag) => {
    await start(p, 'Ngọc Hà', 'memory@anphat.vn')
    await p.goto('/app/memory')
    await expect(p).toHaveURL(/\/app\/memory\/space\//)
    const add = p.getByLabel('Thêm memory chung')
    await expect(p.getByText(/^Chưa có ghi chú chung/)).toBeVisible()
    await shot(p, bag, 'memory-so-trong')
    for (const text of ['Công ty trả lương vào ngày 5 hằng tháng.', 'Khách Hòa Phát nhận hàng ở Bình Dương, liên hệ chị Lan trước khi giao và gửi kèm hoá đơn giá trị gia tăng bản giấy.', 'Báo giá có hiệu lực 7 ngày.']) {
      await add.fill(text)
      await add.press('Enter')
      await expect(p.getByRole('table').getByText(text)).toBeVisible()
    }
    await shot(p, bag, 'memory-so-co-muc')
    await p.getByRole('table').getByRole('button', { name: /^Sửa/ }).first().click()
    await expect(p.getByLabel('Sửa ghi chú')).toBeVisible()
    await shot(p, bag, 'memory-dang-sua', p.getByLabel('Sửa ghi chú'))
    await listScreen(p, bag, 'memory-danh-sach', '/app/memory', 'Memory')
  })
})

test('Skills: trống, form mới, danh sách, đang sửa', async ({ page: p }) => {
  test.setTimeout(240_000)
  await scenes(async (bag) => {
    await start(p, 'Lan', 'skill@anphat.vn')
    await p.goto('/app/skills/mine')
    await expect(p.getByText(/^Bạn chưa có skill nào/)).toBeVisible()
    await shot(p, bag, 'skill-trong')
    const main = p.locator('.pg-main')
    await p.getByRole('button', { name: 'Skill mới' }).click()
    await main.getByLabel('Tên').fill('doi-soat-cong-no')
    await main.getByLabel(/^Mô tả/).fill('Đối soát hoá đơn đầu vào với sổ kế toán, đánh dấu hoá đơn lệch tiền')
    await main.getByLabel('Nội dung').fill('1. Lấy hoá đơn đầu vào tháng.\n2. So từng hoá đơn với sổ.\n3. Đánh dấu hoá đơn lệch tiền.')
    await shot(p, bag, 'skill-moi')
    await p.getByRole('button', { name: 'Lưu skill' }).click()
    const row = p.getByRole('button', { name: 'doi-soat-cong-no' })
    await expect(row).toBeVisible()
    await shot(p, bag, 'skill-co-muc')
    await row.click()
    await expect(main.getByLabel('Nội dung')).toHaveValue(/So từng hoá đơn/)
    await shot(p, bag, 'skill-dang-sua')
    await listScreen(p, bag, 'skill-danh-sach-muc', '/app/skills', 'Skills và Kết nối')
  })
})

test('Kho kiến thức: trống, hộp tạo, chi tiết bộ, nguồn, lỗ hổng, xác nhận xoá, danh sách', async ({ page: p }) => {
  test.setTimeout(420_000)
  await scenes(async (bag) => {
    await start(p, 'Ngọc Hà', 'kho@anphat.vn')
    await setHelperModel(p)
    await p.goto('/app/knowledge')
    await expect(p.getByRole('heading', { name: 'Cho bot đọc tài liệu của công ty' }).first()).toBeVisible()
    await shot(p, bag, 'kho-trong')

    await phoneDialog(p, bag, 'kho-hop-tao-390', '/app/knowledge', 'Tạo bộ tài liệu')
    await p.getByRole('button', { name: 'Tạo bộ tài liệu' }).first().click()
    const form = p.getByRole('dialog', { name: 'Tạo bộ tài liệu' })
    await form.getByLabel('Tên bộ').fill('Sổ tay')
    await form.getByLabel('Mô tả (bot đọc để biết khi nào nên tìm)').fill('Chế độ nghỉ phép, giờ làm việc của nhân viên.')
    await capture(p, bag, 'kho-hop-tao', { roots: DIALOG, boxes: BOXES, sizes: [DESKTOP] })
    await form.getByRole('button', { name: 'Tạo bộ' }).click()
    await expect(form).toBeHidden()
    await expect(p.getByRole('heading', { name: 'Sổ tay' }).first()).toBeVisible()
    const colUrl = p.url()
    await expect(p.getByText(/^Bộ chưa có nguồn nào/)).toBeVisible()
    await shot(p, bag, 'kho-bo-trong')

    await p.getByRole('button', { name: 'Thêm nguồn' }).click()
    await shot(p, bag, 'kho-them-nguon', p.locator('.kb-add'))
    await p.locator('.kb-add input[type=file]').setInputFiles({ name: 'so-tay.pdf', mimeType: 'application/pdf', buffer: readFileSync(`${import.meta.dirname}/../fixtures/so-tay.pdf`) })
    const row = p.locator('.kb-table tr', { hasText: 'so-tay.pdf' })
    await expect(row).toBeVisible({ timeout: 20_000 })
    await expect(row.locator('.kb-stc')).toContainText(/^Xong/, { timeout: 60_000 })
    await p.goto(colUrl)
    await expect(row).toBeVisible()
    await shot(p, bag, 'kho-bo-nguon')
    await row.getByRole('link', { name: 'so-tay.pdf' }).click()
    await expect(p.getByRole('navigation', { name: 'Đường dẫn' })).toContainText('Nguồn')
    await expect(p.getByText(/12 ngay/).first()).toBeVisible()
    await shot(p, bag, 'kho-mot-nguon')

    // Lỗ hổng: như kb-gaps.spec.ts (bot chỉ trả lời theo tài liệu, hỏi câu ngoài tài liệu, Gom ngay).
    await p.goto('/app')
    await p.getByRole('button', { name: 'Mở thông tin Aris' }).click()
    const panel = p.getByRole('complementary', { name: 'Ngăn của Aris' })
    await panel.getByRole('tab', { name: 'Cài đặt' }).click()
    const kb = panel.locator('section.psec').filter({ has: p.getByRole('button', { name: 'Kho kiến thức', exact: true }) })
    const pick = kb.getByRole('checkbox', { name: /Sổ tay/ })
    await pick.click()
    await expect(pick).toBeChecked()
    const docsOnly = kb.getByRole('switch', { name: /Chỉ trả lời theo tài liệu/ })
    await docsOnly.click()
    await expect(docsOnly).toBeChecked()
    await p.getByRole('button', { name: 'Đóng thông tin Aris' }).click()
    await send(p, 'làm việc từ xa được mấy ngày')
    await expect(p.locator('.transcript .msg-row.bot').last()).toContainText('Không tìm thấy trong tài liệu', { timeout: 60_000 })
    await p.goto(colUrl)
    await p.getByRole('tab', { name: /^Lỗ hổng/ }).click()
    const card = p.locator('.gap-card', { hasText: /làm việc từ xa/i })
    await expect(async () => {
      await p.getByRole('button', { name: 'Gom ngay' }).click()
      await expect(card).toBeVisible({ timeout: 4_000 })
    }).toPass({ timeout: 60_000 })
    await shot(p, bag, 'kho-lo-hong', card)
    await card.click()
    const gap = p.getByRole('complementary', { name: 'Chủ đề lỗ hổng' })
    await expect(gap).toBeVisible()
    await shot(p, bag, 'kho-lo-hong-chu-de', gap, 'aside[aria-label="Chủ đề lỗ hổng"]')

    await p.goto(colUrl)
    await p.getByRole('button', { name: 'Xoá bộ' }).click()
    const confirm = p.getByRole('alertdialog')
    await expect(confirm).toBeVisible()
    await shot(p, bag, 'kho-xac-nhan-xoa', confirm, '[role=alertdialog]')
    await confirm.getByRole('button', { name: 'Huỷ' }).click()

    await p.goto('/app/knowledge')
    await expect(p.getByRole('link', { name: /Sổ tay/ }).first()).toBeVisible()
    await shot(p, bag, 'kho-danh-sach-bo')
  })
})

test('Trang App: trống, danh sách, chi tiết, chia sẻ', async ({ page: p }) => {
  test.setTimeout(360_000)
  await scenes(async (bag) => {
    await start(p, 'Ngọc Lan', 'apps@anphat.vn')
    const botUrl = p.url()
    await p.goto('/app/app-pages')
    await expect(p.getByText(/^Nhờ bot làm một trang/)).toBeVisible()
    await shot(p, bag, 'app-trong')

    await p.goto(botUrl)
    await send(p, 'Làm trang doanh số tuần 47')
    const preview = p.getByRole('group', { name: 'Trang Doanh số tuần 47' })
    const allow = p.getByRole('button', { name: 'Cho phép một lần' })
    for (let i = 0; i < 4; i++) {
      await expect(allow.or(preview).first()).toBeVisible({ timeout: 60_000 })
      if (await preview.isVisible()) break
      await allow.first().click()
      await expect(allow).toHaveCount(0, { timeout: 20_000 })
    }
    await expect(p.locator('.transcript .msg-row.bot').last()).toContainText('Em đã làm trang Doanh số tuần 47', { timeout: 60_000 })
    await send(p, 'Mở link công khai trang doanh số, có mật khẩu')
    const card = p.getByRole('article', { name: 'Mở link công khai cho "Doanh số tuần 47"?' })
    await expect(card).toBeVisible({ timeout: 60_000 })
    await card.getByLabel('Mật khẩu do anh đặt').fill('mat-khau-trang-47')
    await card.getByRole('button', { name: 'Duyệt và mở link' }).click()
    await expect(card).toContainText('Đã duyệt, link công khai đã mở.', { timeout: 20_000 })

    await p.goto('/app/app-pages')
    const row = p.getByRole('row', { name: /Doanh số tuần 47/ })
    await expect(row).toContainText('Công khai · mật khẩu')
    await shot(p, bag, 'app-danh-sach')
    await row.click()
    await expect(p).toHaveURL(/\/app\/app-pages\/[0-9a-f-]+$/)
    const detail = p.url()
    await expect(p.frameLocator('iframe[title="Xem trước Doanh số tuần 47 v1"]').getByRole('heading', { name: 'Doanh số tuần 47' })).toBeVisible({ timeout: 30_000 })
    await shot(p, bag, 'app-chi-tiet')
    await p.goto(`${detail}/share`)
    await expect(p.locator('.app-blk .app-url code').first()).toContainText('/a/')
    await shot(p, bag, 'app-chia-se')
    await p.getByRole('button', { name: 'Đổi link (link cũ ngừng chạy)' }).click()
    const confirm = p.getByRole('alertdialog', { name: 'Đổi link' })
    await expect(confirm).toBeVisible()
    await shot(p, bag, 'app-xac-nhan-doi-link', confirm)
    await shot(p, bag, 'app-chia-se-nhung', p.getByRole('heading', { name: 'Nhúng vào website' }))
  })
})

test('trạng thái lỗi: RPC của từng màn trả 500', async ({ page: p }) => {
  test.setTimeout(360_000)
  await scenes(async (bag) => {
    await start(p, 'Hải Yến', 'errors@anphat.vn')
    const cases: Array<[string, string, RegExp, (p: Page) => Locator]> = [
      ['loi-hom-nay', '/app/today', /\/rpc\/today\/overview/, (p) => p.getByText('Không tải được Hôm nay.')],
      ['loi-cho-ban', '/app/waiting', /\/rpc\/waiting\/list/, (p) => p.getByText('Không tải được danh sách đang chờ.')],
      ['loi-lich-viec', '/app/routines', /\/rpc\/routines\/list/, (p) => p.getByRole('alert').first()],
      ['loi-kho', '/app/knowledge', /\/rpc\/kb\/list/, (p) => p.getByRole('alert').first()],
      ['loi-trang-app', '/app/app-pages', /\/rpc\/apps\/list/, (p) => p.getByRole('alert').first()],
    ]
    for (const [name, path, rpc, seen] of cases) {
      await p.route(rpc, (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ json: { defined: false, code: 'INTERNAL_SERVER_ERROR', status: 500, message: 'Máy chủ đang bận, thử lại sau.' } }) }))
      await p.goto(path)
      await expect.soft(seen(p), `${name}: phải có câu báo lỗi`).toBeVisible({ timeout: 40_000 })
      await shot(p, bag, name)
      await p.unroute(rpc)
    }
  })
})
