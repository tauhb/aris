import { expect, type Page, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// GĐ 6B Provider giọng, bản vẽ docs/design/provider-giong. Server giọng giả (tương thích OpenAI) và kịch bản create_speech ở global-setup.ts.
const VOICE_URL = () => process.env.ARIS_E2E_VOICE_URL!
const VOICE_KEY = () => process.env.ARIS_E2E_VOICE_KEY!
const settings = (p: Page, s: string) => p.goto(`${new URL(p.url()).pathname}?settings=${s}`)
// VOICE_SHOTS: thư mục chụp ảnh so bản vẽ (1440 và 390, sáng và tối); không đặt thì không chụp.
const SHOTS = process.env.VOICE_SHOTS
async function shots(p: Page, name: string) {
  if (!SHOTS) return
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(300)
    for (const theme of ['light', 'dark']) {
      await p.evaluate((t) => { document.documentElement.dataset.theme = t }, theme); await p.waitForTimeout(200)
      await p.screenshot({ path: `${SHOTS}/${name}-${w}-${theme === 'light' ? 'sang' : 'toi'}.png` })
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 }); await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
}

/** Mic giả: getUserMedia và MediaRecorder trả một đoạn ghi; speechSynthesis giả để biết khi nào đọc bằng trình duyệt. */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    const spoken: string[] = []
    w.__spoken = spoken
    class U { text: string; voice = null; lang = ''; rate = 1; onend: (() => void) | null = null; onerror: (() => void) | null = null; constructor(t: string) { this.text = t } }
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, writable: true, value: U })
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: Object.assign(new EventTarget(), {
      speak: (u: U) => { spoken.push(u.text) }, cancel: () => {}, resume: () => {}, speaking: false, pending: false, getVoices: () => [],
    }) })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } })
    class Rec {
      static isTypeSupported = (m: string) => m === 'audio/webm;codecs=opus'
      mimeType = 'audio/webm;codecs=opus'; ondataavailable: ((e: { data: Blob }) => void) | null = null; onstop: (() => void) | null = null
      start() {}
      stop() { this.ondataavailable?.({ data: new Blob([new Uint8Array(4000)], { type: this.mimeType }) }); setTimeout(() => this.onstop?.(), 300) }
    }
    Object.defineProperty(window, 'MediaRecorder', { configurable: true, writable: true, value: Rec })
  })
})

test('khoá giọng công ty → giọng của bot → đọc to qua server, mic qua server, bot tạo tệp giọng nói; thẻ Giọng ở quản trị', async ({ page }) => {
  test.setTimeout(180_000)
  await signUp(page, 'Lan', 'lan-giong@anphat.vn')
  await onboard(page)

  // Cài đặt → Voice: thêm khoá server tương thích OpenAI (công ty vì Lan là chủ).
  await settings(page, 'voice')
  const dlg = page.getByRole('dialog', { name: 'Cài đặt' })
  await expect(dlg.getByRole('heading', { name: 'Voice' })).toBeVisible()
  await dlg.getByRole('button', { name: 'Thêm provider' }).click()
  const add = page.getByRole('dialog', { name: 'Thêm provider' })
  await add.getByRole('radio', { name: /Tương thích OpenAI/ }).check()
  await add.getByLabel('Địa chỉ server').fill(VOICE_URL())
  await add.getByLabel('Dùng để nhận giọng').check()
  await add.getByLabel('Khoá API').fill(VOICE_KEY())
  await add.getByRole('button', { name: 'Kiểm và lưu' }).click()
  // Bước 2: Chọn giọng ngay trong hộp; chọn "minh" làm giọng mặc định của công ty.
  const pick = page.getByRole('dialog', { name: 'Chọn giọng' })
  await expect(pick.getByRole('listitem')).toHaveCount(2)
  await pick.getByRole('button', { name: /^minh/ }).click()
  await shots(page, 'chon-giong')
  await pick.getByRole('button', { name: 'Dùng giọng này' }).click()
  await expect(pick).toHaveCount(0)
  await expect(dlg.locator('.voice-default')).toContainText('Giọng mặc định')
  await expect(dlg.locator('.voice-default b')).toHaveText('minh')
  await shots(page, 'giong-mac-dinh')
  await expect(dlg.getByText(/khoá …0001 · Công ty · Đọc, Nhận giọng/)).toBeVisible()
  await expect(dlg.getByText('Hoạt động')).toBeVisible()
  await expect(dlg.getByRole('combobox', { name: 'Đọc to bằng' })).toHaveValue('bot')
  await dlg.getByRole('combobox', { name: 'Nhận giọng bằng' }).selectOption({ label: 'Tương thích OpenAI' })
  await expect(dlg.getByRole('combobox', { name: 'Nhận giọng bằng' })).not.toHaveValue('browser')
  await dlg.getByRole('button', { name: 'Đóng cài đặt' }).click()

  // Ngăn bot → Cài đặt → Giọng: chọn "lan".
  await page.getByRole('button', { name: 'Mở thông tin Aris' }).click()
  const panel = page.getByRole('complementary', { name: 'Ngăn của Aris' })
  await panel.getByRole('tab', { name: 'Cài đặt' }).click()
  const voiceBtn = panel.getByRole('button', { name: 'Giọng', exact: true })
  await expect(voiceBtn).toHaveText('Theo công ty · minh')
  await voiceBtn.click()
  const list = panel.getByRole('listbox', { name: 'Giọng' })
  await expect(list.getByRole('option')).toHaveCount(3)
  await list.getByRole('option', { name: /lan/ }).click()
  await expect(voiceBtn).toHaveText('lan')
  await page.getByRole('button', { name: 'Đóng thông tin Aris' }).click()

  // Đọc to: gọi /api/voice/read, phát mp3, không đọc bằng trình duyệt.
  const box = page.getByLabel('Tin nhắn', { exact: true })
  await box.fill('kể chuyện dài')
  await box.press('Enter')
  const bot = page.locator('.transcript .msg-row.bot').last()
  await expect(bot).toContainText('Ngày xửa ngày xưa', { timeout: 30_000 })
  await bot.hover()
  const read = page.waitForResponse((r) => r.url().includes('/api/voice/read?') && r.url().includes('part=0'))
  await bot.getByRole('button', { name: 'Đọc to' }).click()
  const res = await read
  expect(res.status()).toBe(200)
  expect(res.headers()['content-type']).toBe('audio/mpeg')
  await expect(bot.getByRole('button', { name: 'Dừng đọc' })).toBeVisible()
  await expect(page.getByText('Giọng của bot lỗi, đang đọc bằng giọng trình duyệt')).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken.length)).toBe(0)
  await bot.getByRole('button', { name: 'Dừng đọc' }).click()

  // Mic qua server: giữ, thả → "Đang chuyển chữ…", chữ vào ô, không tự gửi.
  const mic = page.getByRole('button', { name: 'Giữ để nói' })
  const b = (await mic.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.down()
  await expect(page.getByText('Đang nghe…')).toBeVisible()
  await page.waitForTimeout(700)
  const tr = page.waitForResponse((r) => r.url().endsWith('/api/voice/transcribe'))
  await page.mouse.up()
  await expect(page.getByText('Đang chuyển chữ…')).toBeVisible()
  expect((await tr).status()).toBe(200)
  await expect(box).toHaveValue('xin chào Tín, gửi báo cáo tuần')
  await box.fill('')

  // Bot tạo tệp giọng nói: thẻ tệp âm thanh có nút phát và tải.
  await box.fill('tạo bản tin giọng nói buổi sáng')
  await box.press('Enter')
  await expect(page.locator('.transcript .audio-file').getByText('ban-tin-sang.mp3')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('button', { name: 'Phát ban-tin-sang.mp3' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Tải ban-tin-sang.mp3' })).toBeVisible()

  // Usage: thẻ Giọng có đọc to, tạo giọng nói, nhận giọng.
  await settings(page, 'usage')
  const ug = page.getByRole('region', { name: 'Giọng' })
  await expect(ug).toContainText('Đọc to')
  await expect(ug).toContainText('Tạo giọng nói')
  await expect(ug).toContainText('Nhận giọng')

  // Quản trị → Tổng quan: thẻ Giọng, chọn giọng mặc định.
  await page.goto('/admin')
  const card = page.getByRole('region', { name: 'Giọng' })
  await expect(card).toBeVisible()
  await card.getByRole('combobox', { name: 'Giọng mặc định' }).selectOption({ label: 'minh · Tương thích OpenAI' })
  await expect(card.getByRole('combobox', { name: 'Giọng mặc định' })).toHaveValue(/minh$/)
  await expect(card.getByRole('switch', { name: 'Cho thành viên thêm khoá riêng' })).toBeChecked()
})
