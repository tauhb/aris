import { expect, type Page, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// GĐ 7 Phần 2: bảng tìm nhanh ⌘K (Gần đây, tìm bot không dấu, lệnh Cài đặt, Esc, nút Tìm nhanh trên điện thoại).

async function newBot(p: Page, name: string) {
  await p.getByRole('button', { name: 'Tạo mới' }).click()
  await p.getByRole('menuitem', { name: 'Bot mới' }).click()
  await p.getByLabel('Tên bot').fill(name)
  await p.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(p.getByRole('heading', { level: 1, name })).toBeVisible()
}

const dialog = (p: Page) => p.getByRole('dialog', { name: 'Tìm nhanh' })
const box = (p: Page) => dialog(p).getByRole('combobox', { name: 'Tìm nhanh' })

test('⌘K: Gần đây, tìm bot không dấu, lệnh Cài đặt, Esc; điện thoại có nút Tìm nhanh', async ({ browser }) => {
  test.setTimeout(120_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await ctx.newPage()
  await signUp(p, 'Thu Trang', 'cmdk@anphat.vn')
  await onboard(p)
  await newBot(p, 'Tín')
  await newBot(p, 'Hà')
  const idOf = (u: string) => new URL(u).pathname.split('/').pop()!
  const haUrl = p.url()
  await p.locator('.bot-row', { hasText: 'Tín' }).first().click()
  await expect(p.getByRole('heading', { level: 1, name: 'Tín' })).toBeVisible()
  const tinUrl = p.url()
  expect(idOf(tinUrl)).not.toBe(idOf(haUrl))

  // Mở bảng: có hộp thoại, nhóm Gần đây có bot vừa mở.
  await p.keyboard.press('ControlOrMeta+k')
  await expect(dialog(p)).toBeVisible()
  await expect(box(p)).toBeFocused()
  await expect(dialog(p).getByRole('group', { name: 'Gần đây' }).getByRole('option', { name: /Tín/ })).toBeVisible()

  // Gõ hai chữ đầu tên bot thứ hai không dấu, Enter mở bot đó.
  await box(p).fill('ha')
  await expect(dialog(p).getByRole('option', { name: /Hà/ }).first()).toBeVisible()
  await p.keyboard.press('Enter')
  await expect(dialog(p)).toBeHidden()
  await expect(p).toHaveURL(new RegExp(`/app/${idOf(haUrl)}`))
  await expect(p.getByRole('heading', { level: 1, name: 'Hà' })).toBeVisible()

  // Lệnh Cài đặt › Chung.
  await p.keyboard.press('ControlOrMeta+k')
  await box(p).fill('Cài đặt')
  await dialog(p).getByRole('option', { name: 'Cài đặt › Chung' }).click()
  await expect(dialog(p)).toBeHidden()
  await expect(p).toHaveURL(/settings=general/)
  await expect(p.getByRole('dialog', { name: 'Cài đặt' })).toBeVisible()

  // Esc đóng bảng.
  await p.getByRole('button', { name: 'Đóng cài đặt' }).click()
  await expect(p.getByRole('dialog', { name: 'Cài đặt' })).toBeHidden()
  await p.keyboard.press('ControlOrMeta+k')
  await expect(dialog(p)).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(dialog(p)).toBeHidden()

  // Điện thoại: nút Tìm nhanh ở màn danh sách mở bảng toàn màn; Quay lại đóng.
  await p.setViewportSize({ width: 390, height: 844 })
  await p.goto('/app')
  await expect(p.getByRole('navigation', { name: 'Điều hướng chính' })).toBeVisible()
  await p.waitForTimeout(1000)
  await p.getByRole('button', { name: 'Tìm nhanh' }).click()
  await expect(dialog(p)).toBeVisible()
  await dialog(p).getByRole('button', { name: 'Quay lại' }).click()
  await expect(dialog(p)).toBeHidden()
  await ctx.close()
})
