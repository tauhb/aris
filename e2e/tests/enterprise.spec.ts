import { expect, type Browser, type Page, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// GĐ 5D Doanh nghiệp, bản vẽ docs/design/doanh-nghiep. Không cần model: kiểm danh mục skill qua bảng chọn `/` (skills.forBot dùng resolveBotCapabilities).
async function person(browser: Browser, name: string, email: string, inviteUrl?: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await ctx.newPage()
  await signUp(p, name, email, inviteUrl)
  if (!inviteUrl) { await onboard(p); return p }
  // Người được mời vào công ty có sẵn: onboarding ngắn, model do công ty đã kết nối.
  await p.getByRole('button', { name: 'Công việc' }).click()
  await p.getByRole('button', { name: '2–10' }).click()
  await p.getByRole('button', { name: 'Tiếp tục' }).click()
  await expect(p.getByRole('heading', { name: 'Chọn model cho Aris' })).toBeVisible()
  await p.getByRole('button', { name: 'Bắt đầu' }).click()
  await expect(p.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
  return p
}
async function slashNames(p: Page): Promise<string[]> {
  const box = p.getByRole('combobox', { name: 'Tin nhắn', exact: true })
  await box.fill('/')
  const list = p.getByRole('listbox', { name: /^Skill .* dùng được$/ })
  await expect(list).toBeVisible()
  const names = await list.getByRole('option').allTextContents()
  await box.fill('')
  return names
}
const has = (names: string[], s: string) => names.some((n) => n.includes(s))

test('thành viên đề xuất, quản trị duyệt theo phòng ban, bot của thành viên khác trong phòng ban dùng được; gán skill và bật công tắc thì bot không thấy skill khác', async ({ browser }) => {
  test.setTimeout(240_000)
  const stamp = Date.now()
  const minh = await person(browser, 'Minh', `minh-${stamp}@anphat.vn`)
  // Mời Lan và Thảo từ trang quản trị
  await minh.goto('/admin/members')
  const lanEmail = `lan-${stamp}@anphat.vn`, thaoEmail = `thao-${stamp}@anphat.vn`
  const links: string[] = []
  for (const e of [lanEmail, thaoEmail]) {
    await minh.getByRole('button', { name: 'Mời thành viên' }).click()
    const inv = minh.getByRole('dialog', { name: 'Mời thành viên' })
    await inv.getByLabel('Email').fill(e)
    await inv.getByRole('button', { name: 'Mời', exact: true }).click()
    await expect(inv.getByText(`Gửi liên kết này cho ${e}. Liên kết chỉ hiện một lần, hạn 7 ngày.`)).toBeVisible()
    const link = inv.getByLabel('Liên kết mời')
    await expect(link).toHaveValue(/\/sign-up#invite=[\w-]+$/)
    links.push(await link.inputValue())
    await inv.getByRole('button', { name: 'Đóng', exact: true }).click()
  }
  // Hai người vào bằng đúng liên kết vừa nhận.
  const lan = await person(browser, 'Lan', lanEmail, links[0])
  const thao = await person(browser, 'Thảo', thaoEmail, links[1])
  // Thảo có bot Tín (bot mặc định Aris chạy engine agent, không có khối Skills ở ngăn bot)
  await thao.getByRole('button', { name: 'Tạo mới' }).click()
  await thao.getByRole('menuitem', { name: 'Bot mới' }).click()
  await thao.getByLabel('Tên bot').fill('Tín')
  await thao.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(thao.getByRole('heading', { level: 1, name: 'Tín' })).toBeVisible()
  const botUrl = thao.url()
  // Phòng Kế toán gồm Lan và Thảo
  await minh.reload()
  await minh.getByRole('button', { name: 'Phòng ban mới' }).click()
  await minh.getByLabel('Tên phòng ban mới').fill('Kế toán')
  await minh.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(minh.getByRole('button', { name: 'Đổi tên Kế toán' })).toBeVisible()
  for (const n of ['Lan', 'Thảo']) {
    await minh.getByRole('button', { name: `Phòng ban của ${n}` }).click()
    await minh.getByRole('checkbox', { name: 'Kế toán' }).click()
    await expect(minh.getByRole('row', { name: new RegExp(n) }).locator('.adm-dept-names')).toContainText('Kế toán')
    await minh.keyboard.press('Escape')
  }
  // Lan tạo skill và đề xuất
  await lan.goto('/app?settings=skills')
  await expect(lan.getByRole('heading', { level: 1, name: 'Skills của tôi' })).toBeVisible()
  await lan.getByRole('button', { name: 'Skill mới' }).click()
  const ed = lan.locator('.pg-main')
  await ed.getByLabel('Tên').fill('viet-email-khach')
  await ed.getByLabel(/^Mô tả/).fill('Viết email trả lời khách')
  await ed.getByLabel('Nội dung').fill('# Viết email\nXưng em, gọi anh/chị.')
  await lan.getByRole('radio', { name: 'Tất cả space của bạn' }).check()
  await lan.getByRole('button', { name: 'Lưu skill' }).click()
  await lan.getByRole('button', { name: 'Đề xuất lên công ty' }).click()
  await expect(lan.getByText('Chờ duyệt').first()).toBeVisible()
  // Thảo chưa thấy skill
  await thao.goto(botUrl)
  expect(has(await slashNames(thao), 'viet-email-khach')).toBe(false)
  // Minh duyệt với phạm vi phòng Kế toán
  await minh.goto('/admin/skill')
  await minh.getByRole('tab', { name: /Chờ duyệt/ }).click()
  await minh.getByRole('button', { name: 'Duyệt', exact: true }).first().click()
  const dlg = minh.getByRole('dialog', { name: 'Duyệt viet-email-khach' })
  await dlg.getByRole('radio', { name: 'Chọn phòng ban và space' }).check()
  await dlg.getByRole('checkbox', { name: 'Kế toán' }).first().check()
  await dlg.getByRole('button', { name: 'Duyệt', exact: true }).click()
  await expect(dlg).toBeHidden()
  // Bot của Thảo (cùng phòng ban) thấy skill công ty
  await thao.goto(botUrl)
  await expect.poll(async () => has(await slashNames(thao), 'viet-email-khach'), { timeout: 20_000 }).toBe(true)
  // Thảo tạo skill riêng, gán ở ngăn bot → công tắc tự bật → bot không thấy skill công ty nữa
  await thao.goto('/app?settings=skills')
  await expect(thao.getByRole('heading', { level: 1, name: 'Skills của tôi' })).toBeVisible()
  await thao.getByRole('button', { name: 'Skill mới' }).click()
  const ed2 = thao.locator('.pg-main')
  await ed2.getByLabel('Tên').fill('tom-tat-hop-dong')
  await ed2.getByLabel(/^Mô tả/).fill('Tóm tắt hợp đồng')
  await ed2.getByLabel('Nội dung').fill('# Tóm tắt\nBa ý chính.')
  await thao.getByRole('radio', { name: 'Tất cả space của bạn' }).check()
  await thao.getByRole('button', { name: 'Lưu skill' }).click()
  await expect(thao.getByRole('button', { name: 'tom-tat-hop-dong' })).toBeVisible()
  await thao.goto(botUrl)
  await thao.getByRole('button', { name: 'Mở ngăn của Tín' }).click()
  await thao.getByRole('button', { name: 'Gán skill' }).click()
  const pick = thao.getByRole('dialog', { name: 'Gán skill cho Tín' })
  await pick.getByRole('checkbox', { name: /tom-tat-hop-dong/ }).check()
  await pick.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(pick).toBeHidden()
  await expect(thao.getByRole('switch', { name: 'Chỉ dùng skill được gán' })).toHaveAttribute('aria-checked', 'true')
  // Bảng `/` giữ bản cũ trong lúc tải lại (SkillPicker), nên chờ bản mới.
  await expect.poll(async () => has(await slashNames(thao), 'viet-email-khach'), { timeout: 15_000 }).toBe(false)
  const names = await slashNames(thao)
  expect(has(names, 'tom-tat-hop-dong')).toBe(true)
  expect(has(names, 'office')).toBe(true)
  // Thành viên không vào được trang quản trị
  await lan.goto('/admin')
  await expect(lan.getByText('Chỉ chủ sở hữu và quản trị mới vào trang quản trị.')).toBeVisible()
  // Nhật ký có dòng duyệt
  await minh.goto('/admin/audit-log')
  await expect(minh.getByText(/duyệt đề xuất skill/).first()).toBeVisible()
})
