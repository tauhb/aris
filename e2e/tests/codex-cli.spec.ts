import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { fakeCodex } from '@aris/testkit'
import { onboard, signUp } from './helpers.ts'

const API = 'http://127.0.0.1:3411'
const HAND = resolve(import.meta.dirname, '../../machines/hand/bin/aris-hand')
const SHOTS = resolve(import.meta.dirname, '../../docs/design/codex-cli/app')
const shot = (name: string) => join(SHOTS, `${name}.png`)
const settings = (p: Page, s: string) => p.goto(`${new URL(p.url()).pathname}?settings=${s}`)

test('Codex trên máy đã ghép: thẻ tự hiện, chọn model, thẻ duyệt, máy tắt, thu hồi', async ({ browser }) => {
  test.setTimeout(300_000)
  mkdirSync(SHOTS, { recursive: true })
  const fake = fakeCodex()
  const cfg = mkdtempSync(join(tmpdir(), 'aris-e2e-cfg-')), root = mkdtempSync(join(tmpdir(), 'aris-e2e-root-'))
  const env = { ...process.env, ARIS_CONFIG_DIR: cfg, PATH: `${fake.bin}:${process.env.PATH}`, ...fake.env }
  let hand: ChildProcess | undefined
  const startHand = () => { hand = spawn(HAND, ['run'], { env, stdio: 'ignore' }) }
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const a = await ctx.newPage()
    await signUp(a, 'Trần Minh Anh', 'codex-cli@anphat.vn')
    await onboard(a)

    // Chưa ghép máy: mục Trên máy này mời ghép.
    await settings(a, 'models')
    await expect(a.getByRole('heading', { name: 'Gói dịch vụ' })).toBeVisible()
    await expect(a.getByRole('heading', { name: 'Nhà cung cấp qua API' })).toBeVisible()
    await expect(a.getByText(/Chưa ghép máy nào/)).toBeVisible()
    await a.screenshot({ path: shot('1-chua-ghep') })
    await a.getByRole('button', { name: 'Ghép máy', exact: true }).click()

    // Ghép máy thật bằng aris-hand, `codex` giả nằm trong PATH.
    await a.getByRole('switch', { name: 'Cho phép Mac của thành viên' }).click()
    await a.getByRole('button', { name: 'Ghép máy mới' }).click()
    const code = (await a.locator('.pair-code b').textContent())!.trim()
    execFileSync(HAND, ['pair', API, code, '--name', 'MacBook của Anh', '--root', root], { env })
    startHand()
    await expect(a.getByText('đã ghép vào space')).toBeVisible({ timeout: 30_000 })
    await a.keyboard.press('Escape')

    // Thẻ tự hiện, đóng sẵn; bấm để mở.
    await a.reload()
    await settings(a, 'models')
    const head = a.getByRole('button', { name: /^Codex trên máy này/ })
    await expect(head).toBeVisible({ timeout: 30_000 })
    await expect(head).toHaveAttribute('aria-expanded', 'false')
    await expect(head).toContainText('ChatGPT Plus · bản 0.160.0')
    await expect(a.getByText('gpt-6-luna')).toBeHidden()
    await a.screenshot({ path: shot('2-the-dong') })
    await head.click()
    await expect(a.getByText('gpt-6-luna')).toBeVisible()
    await expect(a.getByText('Tuần: đã dùng 87%', { exact: false })).toBeVisible()
    await a.screenshot({ path: shot('3-the-mo') })

    // Màn Máy tính có dòng trạng thái.
    await settings(a, 'computers')
    await expect(a.getByText('Codex 0.160.0 · ChatGPT Plus · đã đăng nhập')).toBeVisible()

    // Chọn model trên máy ở bộ chọn, gửi tin có lệnh, duyệt.
    await a.goto(new URL(a.url()).pathname)
    await a.getByRole('button', { name: /^Model:/ }).click()
    await expect(a.getByText('Trên máy này · Codex', { exact: true })).toBeVisible()
    await a.screenshot({ path: shot('4-bo-chon') })
    await a.getByRole('option', { name: /gpt-6-luna/ }).click()
    await expect(a.getByRole('button', { name: 'Model: gpt-6-luna' })).toBeVisible()
    await a.getByLabel('Tin nhắn', { exact: true }).fill('CHẠY lệnh giúp em')
    await a.keyboard.press('Enter')
    const t = a.locator('.transcript')
    await expect(t.getByText('muốn chạy lệnh trên máy này')).toBeVisible({ timeout: 30_000 })
    await expect(t.getByText('touch da-chay.txt')).toBeVisible()
    await expect(t.getByText(/tính vào hạn mức gói ChatGPT/)).toBeVisible()
    await expect(t.getByRole('button', { name: 'Luôn cho phép' })).toBeHidden()
    const order = await t.locator('.agent-step, .apv-where').allTextContents()
    expect(order[0]).toContain('Em chạy lệnh trong thư mục làm việc.')
    await a.screenshot({ path: shot('5-the-duyet') })
    await t.getByRole('button', { name: 'Cho phép một lần' }).click()
    await expect(t.getByText('Đã chạy xong.')).toBeVisible({ timeout: 30_000 })
    await expect(t.locator('.agent-step').getByText('Em chạy lệnh trong thư mục làm việc.')).toBeVisible()
    await expect(t.locator('.agent-step').getByText('Đã chạy: touch da-chay.txt')).toBeVisible()
    await a.screenshot({ path: shot('6-da-chay') })

    // Ngăn bot ẩn chuỗi và nói rõ vì sao.
    await a.getByRole('button', { name: /^Mở thông tin/ }).click()
    await expect(a.getByText(/không có model dự phòng/)).toBeVisible()
    await a.screenshot({ path: shot('7-ngan-bot') })

    // Điện thoại.
    await a.setViewportSize({ width: 390, height: 844 })
    await settings(a, 'models')
    await expect(a.getByRole('heading', { name: 'Trên máy này' })).toBeVisible()
    await a.screenshot({ path: shot('8-dien-thoai') })
    await a.setViewportSize({ width: 1440, height: 900 })

    // Tắt hand: thẻ báo máy tắt, chat báo đúng và có đường đổi model.
    hand!.kill('SIGKILL')
    // Máy thử có thể có sẵn CLI khác: chỉ xem thẻ Codex.
    const codexOff = () => a.locator('.prov-card').filter({ hasText: 'Codex trên máy này' }).getByText('Máy đang tắt')
    await expect(codexOff()).toBeVisible({ timeout: 40_000 }).catch(async () => {
      await a.reload()
      await expect(codexOff()).toBeVisible({ timeout: 40_000 })
    })
    await a.screenshot({ path: shot('9-may-tat') })
    await a.goto(new URL(a.url()).pathname)
    await a.getByLabel('Tin nhắn', { exact: true }).fill('máy tắt rồi')
    await a.keyboard.press('Enter')
    await expect(t.getByText(/đang tắt/)).toBeVisible({ timeout: 30_000 })
    await expect(t.getByRole('button', { name: 'Đổi model' })).toBeVisible()
    await a.screenshot({ path: shot('10-chat-may-tat') })

    // Bật lại rồi thu hồi: thẻ mất, bot về chưa có model.
    startHand()
    await settings(a, 'computers')
    await a.getByRole('button', { name: 'Gỡ máy…' }).click()
    await a.getByRole('alertdialog').getByRole('button', { name: /Gỡ/ }).click()
    await settings(a, 'models')
    await expect(a.getByText(/Chưa ghép máy nào/)).toBeVisible({ timeout: 20_000 })
    await expect(a.getByText('Codex trên máy này')).toBeHidden()
    await ctx.close()
  } finally {
    hand?.kill('SIGKILL')
    fake.close()
  }
})
