import { expect, type Locator, type Page, test } from '@playwright/test'
import { onboard, setTheme, signUp } from './helpers.ts'

// GĐ 5C Skills, bản vẽ docs/design/skills-office. Kịch bản model giả ở global-setup.ts (scriptSkills).
// SKILLS_SHOTS: thư mục chụp ảnh so bản vẽ (1440 và 390, sáng và tối); không đặt thì không chụp.
const SHOTS = process.env.SKILLS_SHOTS

async function shot(p: Page, name: string, focus?: Locator) {
  if (!SHOTS) return
  if (focus) await focus.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await p.mouse.move(p.viewportSize()!.width - 2, p.viewportSize()!.height / 2)
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${SHOTS}/${name}.png` })
  await p.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${SHOTS}/${name}-dark.png` })
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await p.waitForTimeout(300)
}
/** Ảnh 1440 rồi 390 (điện thoại), về lại 1440. */
async function shots(p: Page, name: string, focus?: Locator) {
  await shot(p, `${name}-1440`, focus)
  if (!SHOTS) return
  await p.setViewportSize({ width: 390, height: 844 })
  await p.waitForTimeout(400)
  await shot(p, `${name}-390`, focus)
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.waitForTimeout(400)
}

/** GĐ 7 P1: Skills là trang riêng; vùng nội dung của trang thay cho hộp Cài đặt. */
const dlg = (p: Page) => p.locator('.pg-main')
const settingsAt = async (p: Page) => {
  await p.goto('/app/skills/mine')
  await expect(p.getByRole('heading', { level: 1, name: 'Skills của tôi' })).toBeVisible()
}

test('Skills: tạo skill có phạm vi, bot lưu skill có dòng Đã lưu và Hoàn tác, gọi skill bằng / thì model nhận <skill_content>', async ({ browser }) => {
  test.setTimeout(240_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await ctx.newPage()
  await signUp(p, 'Lan', 'lan-skill@anphat.vn')
  await onboard(p)
  await setTheme(p, 'light')
  const chatUrl = p.url()

  // trang Skills và Kết nối: Skill mới, có hiệu lực ở mọi space.
  await settingsAt(p)
  await expect(p.getByRole('link', { name: /^Có sẵn/ })).toContainText('10')
  await p.getByRole('button', { name: 'Skill mới' }).click()
  await dlg(p).getByLabel('Tên').fill('doi-soat-e2e')
  await expect(p.getByText('Chữ thường, số và dấu gạch ngang. Gõ /doi-soat-e2e để gọi.')).toBeVisible()
  await dlg(p).getByLabel(/^Mô tả/).fill('Đối soát hoá đơn đầu vào với sổ kế toán, đánh dấu hoá đơn lệch tiền')
  await dlg(p).getByLabel('Nội dung').fill('1. Lấy hoá đơn đầu vào tháng.\n2. BUOC-E2E-DOI-SOAT: so từng hoá đơn với sổ.\n3. Đánh dấu hoá đơn lệch tiền.')
  await p.getByRole('radio', { name: 'Tất cả space của bạn' }).check()
  await shots(p, 'skill-moi')
  await p.getByRole('button', { name: 'Lưu skill' }).click()
  const row = p.getByRole('button', { name: 'doi-soat-e2e' })
  await expect(row).toContainText('Viết tay · Tất cả space')
  await shots(p, 'skills')

  // Tên trùng: máy chủ báo dưới ô tên.
  await p.getByRole('button', { name: 'Skill mới' }).click()
  await dlg(p).getByLabel('Tên').fill('doi-soat-e2e')
  await dlg(p).getByLabel(/^Mô tả/).fill('x')
  await dlg(p).getByLabel('Nội dung').fill('y')
  await p.getByRole('button', { name: 'Lưu skill' }).click()
  await expect(p.getByRole('alert')).toContainText('Bạn đã có skill tên này')
  await p.getByRole('button', { name: 'Huỷ' }).click()

  // Sửa skill: trình soạn không có khối gán bot.
  await row.click()
  await expect(p.getByText('Mọi bot của bạn trong phạm vi này tự chọn dùng skill khi hợp việc.')).toBeVisible()
  await expect(p.getByText(/Bot dùng skill/)).toHaveCount(0)
  await shots(p, 'sua-skill')
  await p.getByRole('button', { name: 'Huỷ' }).click()

  // Bộ Office (mục Có sẵn của trang): chỉ xem.
  await p.getByRole('link', { name: /^Có sẵn/ }).click()
  await expect(p.getByRole('heading', { level: 1, name: 'Có sẵn' })).toBeVisible()
  await p.getByRole('button', { name: /office-docx/ }).click()
  await expect(p.getByLabel('Nội dung office-docx')).toBeVisible()
  await expect(p.getByRole('button', { name: /^Lưu/ })).toHaveCount(0)
  await shots(p, 'office')
  await settingsAt(p)

  // Lấy từ GitHub: đường dẫn ngoài GitHub bị từ chối ngay (không ra mạng).
  await p.getByRole('button', { name: 'Lấy từ GitHub' }).click()
  await p.getByLabel('Đường dẫn GitHub').fill('https://example.com/anphat-tools/skills')
  await p.getByRole('button', { name: 'Lấy', exact: true }).click()
  await expect(p.getByRole('alert')).toBeVisible()
  await expect(p.getByText('Đường dẫn dùng được')).toBeVisible()
  await shots(p, 'github-loi')
  // Xem trước: trả lời giả của RPC (e2e không ra GitHub thật), chỉ để chụp màn xem trước.
  await p.route('**/rpc/skills/githubPreview', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ json: {
    name: 'tom-tat-hop-dong', description: 'Tóm tắt hợp đồng mua bán, nêu điều khoản phạt, thanh toán, rủi ro',
    body: 'Đọc hợp đồng người dùng gửi. Tóm tắt trong một bảng: các bên, giá trị, thời hạn,\nđiều khoản thanh toán, phạt vi phạm, bảo hành.',
    sourceUrl: 'https://github.com/anphat-tools/skills/tree/main/tom-tat-hop-dong', note: 'Chỉ lấy SKILL.md; các tệp khác trong thư mục được bỏ qua.',
  }, meta: [] }) }))
  await p.getByLabel('Đường dẫn GitHub').fill('https://github.com/anphat-tools/skills/tree/main/tom-tat-hop-dong')
  await p.getByRole('button', { name: 'Lấy', exact: true }).click()
  await expect(p.getByText('Xem trước, sửa được trước khi lưu')).toBeVisible()
  await shots(p, 'github')
  await p.unroute('**/rpc/skills/githubPreview')
  await p.getByRole('button', { name: 'Huỷ' }).click()

  // Chat: bot tự lưu skill (tạo rồi cập nhật), dòng Đã lưu skill có Xem và Hoàn tác.
  await p.goto(chatUrl)
  const box = p.getByLabel('Tin nhắn', { exact: true })
  const approveIfAsked = async () => {
    const allow = p.getByRole('button', { name: 'Cho phép một lần' })
    if (await allow.isVisible().catch(() => false)) await allow.click()
  }
  await box.fill('Lập báo cáo công nợ tháng 10, rồi lưu cách lập báo cáo công nợ thành skill nhé')
  await box.press('Enter')
  const saved = p.locator('.skill-saved').filter({ hasText: 'Đã lưu skill' })
  await expect(saved.or(p.getByRole('button', { name: 'Cho phép một lần' }))).toBeVisible({ timeout: 30_000 })
  await approveIfAsked()
  await expect(saved).toContainText('bao-cao-cong-no-e2e')
  await expect(p.locator('.transcript').getByText('Em lưu cách làm thành skill để lần sau dùng lại.')).toBeVisible()
  await box.fill('Nhớ thêm cột hạn thanh toán vào skill cho các tháng sau')
  await box.press('Enter')
  const updated = p.locator('.skill-saved').filter({ hasText: 'Đã cập nhật skill' })
  await expect(updated.or(p.getByRole('button', { name: 'Cho phép một lần' }))).toBeVisible({ timeout: 30_000 })
  await approveIfAsked()
  await expect(updated).toContainText('bao-cao-cong-no-e2e')
  await expect(p.locator('.transcript').getByText('Em cũng cập nhật skill cho các tháng sau.')).toBeVisible()
  await shots(p, 'da-luu', updated)

  // Hoàn tác lần lưu đầu: skill đã đổi sau đó nên không hoàn tác được; hoàn tác lần cập nhật thì được.
  // Skill bot vừa tạo: hoàn tác là lưu trữ nên hỏi lại trước.
  await saved.getByRole('button', { name: 'Hoàn tác' }).click()
  await expect(saved).toContainText('Hoàn tác sẽ lưu trữ skill này.')
  await saved.getByRole('button', { name: 'Lưu trữ' }).click()
  await expect(saved.getByRole('alert')).toHaveText('Skill đã đổi sau lần lưu này, không hoàn tác được.')
  await updated.getByRole('button', { name: 'Hoàn tác' }).click()
  await expect(updated).toContainText('Đã hoàn tác về bản trước')
  // Xem mở trang Skills và Kết nối ở skill đó, nội dung đã về bản trước.
  await saved.getByRole('button', { name: 'Xem' }).click()
  await expect(p.getByRole('region', { name: 'Sửa skill bao-cao-cong-no-e2e' })).toBeVisible()
  await expect(dlg(p).getByLabel('Nội dung')).toHaveValue('1. Lấy sổ chi tiết.\n2. Gom theo nhà cung cấp.')
  // Ngăn bot (mục Skill) cũng có dòng "Bot tạo" của skill này: chỉ xét trong Cài đặt.
  await expect(dlg(p).getByText(/^Bot tạo/)).toBeVisible()
  await p.goto(chatUrl)

  // Gõ / mở bảng chọn skill bot thấy; chọn bằng phím, chip hiện, gửi giữ /tên; model nhận <skill_content>.
  await box.click()
  await box.pressSequentially('/')
  const list = p.getByRole('listbox', { name: /Skill .* dùng được/ })
  await expect(list).toBeVisible()
  await expect(list.getByRole('option', { name: /\/doi-soat-e2e/ })).toContainText('Viết tay')
  await expect(list.getByRole('option', { name: /\/office-xlsx/ })).toContainText('Có sẵn')
  await shots(p, 'slash')
  await box.pressSequentially('doi-soat')
  await expect(list.getByRole('option')).toHaveCount(1)
  await box.press('Enter')
  await expect(box).toHaveValue('/doi-soat-e2e ')
  await expect(p.getByLabel('Bỏ skill doi-soat-e2e')).toBeVisible()
  await box.pressSequentially('tháng 10 giúp chị')
  await box.press('Enter')
  await expect(p.locator('.transcript').getByText('Em đã nạp skill doi-soat-e2e và làm theo BUOC-E2E-DOI-SOAT.')).toBeVisible({ timeout: 30_000 })
  const sent = p.locator('.msg.user').filter({ hasText: 'tháng 10 giúp chị' })
  await expect(sent.getByRole('button', { name: '/doi-soat-e2e' })).toBeVisible()
  await shots(p, 'da-gui-chip', sent)
  await ctx.close()
})
