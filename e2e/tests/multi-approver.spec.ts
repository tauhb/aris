// GĐ 3 đợt 2: gửi thẻ xin duyệt giữa hai tài khoản. Kịch bản model giả: scriptMultiApprover trong global-setup.ts.
// CHƯA CHẠY: máy phát triển chưa chạy được trình duyệt cho Playwright. Không tính là đã kiểm.
import { expect, test } from '@playwright/test'
import { inviteMember, onboard, signUp } from './helpers.ts'

const SPACE = 'Bán hàng'
const LAN_EMAIL = 'lan-ma@anphat.vn'

test('người của chat gửi thẻ, người được nêu duyệt ở Chờ bạn mà không đọc được cuộc chat', async ({ browser }) => {
  test.setTimeout(240_000)
  const a = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await signUp(a, 'Minh Anh', 'minhanh-ma@anphat.vn')
  await onboard(a)
  await inviteMember(a, LAN_EMAIL)

  const l = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await signUp(l, 'Lan', LAN_EMAIL)
  await l.getByRole('button', { name: 'Công việc' }).click()
  await l.getByRole('button', { name: '2–10' }).click()
  await l.getByRole('button', { name: 'Tiếp tục' }).click()
  await l.getByRole('button', { name: 'Bắt đầu' }).click()
  await expect(l.getByLabel('Tin nhắn', { exact: true })).toBeVisible()

  await a.goto('/')
  await a.getByRole('button', { name: 'Tạo mới' }).click()
  await a.getByRole('menuitem', { name: 'Space mới' }).click()
  const ns = a.getByRole('dialog', { name: 'Space mới' })
  await ns.getByLabel('Tên space').fill(SPACE)
  await ns.getByRole('checkbox', { name: 'Lan' }).check()
  await ns.getByRole('button', { name: 'Tạo space' }).click()
  await expect(ns).toHaveCount(0)

  await a.getByRole('button', { name: 'Tạo mới' }).click()
  await a.getByRole('menuitem', { name: 'Bot mới' }).click()
  await a.getByLabel('Tên bot').fill('Giá')
  await a.getByLabel('Space', { exact: true }).selectOption({ label: SPACE })
  await a.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(a.getByRole('heading', { level: 1, name: 'Giá' })).toBeVisible()
  await a.getByRole('button', { name: 'Chọn model' }).click()
  await a.getByRole('listbox', { name: 'Model' }).getByRole('option', { name: /mock-a/ }).first().click()

  await a.getByLabel('Tin nhắn', { exact: true }).fill('XIN_DUYET_GIA')
  await a.keyboard.press('Enter')
  await expect(a.getByRole('button', { name: 'Gửi cho Lan' })).toBeVisible()
  await expect(a.getByRole('button', { name: 'Duyệt', exact: true })).toHaveCount(0)
  await a.getByRole('button', { name: 'Gửi cho Lan' }).click()
  await expect(a.getByText('Đã gửi cho Lan, đang chờ.')).toBeVisible()

  await l.goto('/app/waiting')
  await expect(l.getByText('Chốt giá 12 triệu?')).toBeVisible()
  await expect(l.getByText('XIN_DUYET_GIA')).toHaveCount(0)
  await l.getByLabel('Ghi chú cho bot (không bắt buộc)').fill('Chốt được.')
  await l.getByRole('button', { name: 'Duyệt', exact: true }).click()
  await expect(a.getByRole('paragraph').filter({ hasText: 'Lan đã duyệt, em chốt giá.' })).toBeVisible()
})
