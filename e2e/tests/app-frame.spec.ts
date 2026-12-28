import { expect, type Page, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// Khung Vịnh (spec 2026-12-24 đợt 0): sáng tối từ khung hình đầu, ba mức hiệu ứng, danh sách trượt ở 800, điện thoại 390, không gọi ra ngoài máy.

const rootData = (p: Page) => p.evaluate(() => ({ ...document.documentElement.dataset }))

test('giao diện theo máy đã đúng trước khi app chạy, cả ở trang chia sẻ', async ({ browser }) => {
  for (const colorScheme of ['light', 'dark'] as const) {
    const ctx = await browser.newContext({ colorScheme })
    const p = await ctx.newPage()
    await p.route('**/src/main.tsx*', (r) => r.abort())
    for (const path of ['/app', '/share/x']) {
      await p.goto(path)
      expect((await rootData(p)).theme, `${path} ${colorScheme}`).toBe(colorScheme)
    }
    await ctx.close()
  }
})

test('khung: hiệu ứng, danh sách trượt, điện thoại, không gọi ra ngoài', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await ctx.newPage()
  const outside: string[] = []
  p.on('request', (r) => { const u = new URL(r.url()); if (/^https?:$/.test(u.protocol) && u.host !== new URL(baseURL!).host) outside.push(r.url()) })
  await signUp(p, 'Minh Anh', 'khung@anphat.vn')
  await onboard(p)
  const chat = p.url()

  for (const motion of ['full', 'normal', 'off']) {
    await p.evaluate((m) => localStorage.setItem('aris.motion', m), motion)
    await p.reload()
    await expect(p.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
    expect((await rootData(p)).motion).toBe(motion)
  }
  await p.evaluate(() => localStorage.setItem('aris.motion', 'full'))
  await p.emulateMedia({ reducedMotion: 'reduce' })
  await p.reload()
  await expect(p.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
  expect((await rootData(p)).motion).toBe('off')

  await p.setViewportSize({ width: 800, height: 900 })
  const list = p.getByRole('complementary', { name: 'Nhóm và bot của bạn' })
  await expect(list).toBeHidden()
  await p.getByRole('button', { name: 'Danh sách' }).click()
  await expect(list).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(list).toBeHidden()

  await p.setViewportSize({ width: 390, height: 844 })
  for (const url of [chat, new URL('/app', baseURL).href]) {
    await p.goto(url)
    await expect(p.locator('.topbar, .tabbar').filter({ visible: true }).first()).toBeVisible()
    expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), url).toBeLessThanOrEqual(0)
    const small = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>('.topbar button, .tabbar :is(a, button)')]
      .map((e) => ({ name: e.getAttribute('aria-label') ?? e.textContent, r: e.getBoundingClientRect() }))
      // Nút phủ lên viên tên bot đo theo viên; nút ẩn thì rộng 0.
      .filter(({ r }) => r.width > 0 && (r.width < 44 || r.height < 44 || r.right > innerWidth + 0.5))
      .map(({ name, r }) => `${name} ${Math.round(r.width)}x${Math.round(r.height)}`))
    expect(small, url).toEqual([])
  }
  expect(outside).toEqual([])
})
