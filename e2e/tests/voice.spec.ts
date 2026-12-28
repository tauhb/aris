import { expect, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

/** Thay API giọng của trình duyệt bằng bản giả có thể điều khiển từ test. */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    const spoken: string[] = []
    w.__spoken = spoken
    class U { text: string; voice = null; lang = ''; rate = 1; onend: (() => void) | null = null; onerror: (() => void) | null = null; constructor(t: string) { this.text = t } }
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, writable: true, value: U })
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: Object.assign(new EventTarget(), {
      speak: (u: U) => { spoken.push(u.text) }, cancel: () => {}, resume: () => {}, speaking: false, pending: false, getVoices: () => [{ name: 'Linh', lang: 'vi-VN', voiceURI: 'Linh', localService: true, default: true }],
    }) })
    class R { lang = ''; continuous = false; interimResults = false; onresult: ((e: unknown) => void) | null = null; onerror: unknown = null; onend: (() => void) | null = null
      start() { (w as Record<string, unknown>).__rec = this; setTimeout(() => this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: 'tổng hợp đơn trễ' }], { isFinal: true })] }), 50) }
      stop() { setTimeout(() => this.onend?.(), 10) } abort() { this.onend?.() } }
    for (const k of ['SpeechRecognition', 'webkitSpeechRecognition']) Object.defineProperty(window, k, { configurable: true, writable: true, value: R })
  })
})

test('giữ mic nói thì chữ vào ô, chưa gửi; Đọc to tin bot thành Dừng đọc', async ({ page }) => {
  await signUp(page, 'Giọng Nói', 'voice@anphat.vn')
  await onboard(page)
  const box = page.getByLabel('Tin nhắn', { exact: true })
  const mic = page.getByRole('button', { name: 'Giữ để nói' })
  const b = await mic.boundingBox()
  if (!b) throw new Error('không thấy nút mic')
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.down()
  await expect(page.getByText('Đang nghe…')).toBeVisible()
  await page.waitForTimeout(600)
  await page.mouse.up()
  await expect(box).toHaveValue('tổng hợp đơn trễ')
  await expect(page.locator('.transcript .msg-row.user')).toHaveCount(0)
  await box.press('Enter')
  const bot = page.locator('.transcript .msg-row.bot').last()
  await expect(bot).toBeVisible()
  await bot.hover()
  await bot.getByRole('button', { name: 'Đọc to' }).click()
  await expect(bot.getByRole('button', { name: 'Dừng đọc' })).toBeVisible()
  // GĐ 6B: mặc định đọc bằng giọng của bot; chưa có khoá giọng thì server trả 409 rồi mới đọc bằng trình duyệt.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken.length)).toBeGreaterThan(0)
})
