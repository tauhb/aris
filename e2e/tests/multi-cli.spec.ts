import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { fakeAgents } from '@aris/testkit'
import { onboard, signUp } from './helpers.ts'

const API = 'http://127.0.0.1:3411'
const HAND = resolve(import.meta.dirname, '../../machines/hand/bin/aris-hand')
const SHOTS = resolve(import.meta.dirname, '../../docs/design/agent-cli/app')
const settings = (p: Page, s: string) => p.goto(`${new URL(p.url()).pathname}?settings=${s}`)
/** Chụp cả hai giao diện tại chỗ, không tải lại để giữ nguyên menu đang mở. */
async function both(p: Page, name: string) {
  for (const [theme, value] of [['sang', 'light'], ['toi', 'dark']] as const) {
    await p.evaluate((v) => { document.documentElement.dataset.theme = v }, value)
    await p.waitForTimeout(400)
    await p.screenshot({ path: join(SHOTS, `${name}-${theme}-1440.png`) })
  }
}

test('nhiều CLI trên một máy: mỗi CLI một thẻ, danh mục, cách cài, chọn model theo nhóm, thẻ duyệt đúng CLI', async ({ browser }) => {
  test.setTimeout(300_000)
  mkdirSync(SHOTS, { recursive: true })
  const fake = fakeAgents(['claude', 'grok', 'copilot'])
  const cfg = mkdtempSync(join(tmpdir(), 'aris-e2e-cfg-')), root = mkdtempSync(join(tmpdir(), 'aris-e2e-root-'))
  const env = { ...process.env, ARIS_CONFIG_DIR: cfg, PATH: `${fake.bin}:${process.env.PATH}`, ...fake.env }
  let hand: ChildProcess | undefined
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const a = await ctx.newPage()
    await signUp(a, 'Trần Minh Anh', 'nhieu-cli@anphat.vn')
    await onboard(a)

    await settings(a, 'computers')
    await a.getByRole('switch', { name: 'Cho phép Mac của thành viên' }).click()
    await a.getByRole('button', { name: 'Ghép máy mới' }).click()
    const code = (await a.locator('.pair-code b').textContent())!.trim()
    execFileSync(HAND, ['pair', API, code, '--name', 'MacBook của Anh', '--root', root], { env })
    hand = spawn(HAND, ['run'], { env, stdio: 'ignore' })
    await expect(a.getByText('đã ghép vào space')).toBeVisible({ timeout: 30_000 })
    await a.keyboard.press('Escape')

    // Màn Models: mỗi CLI một thẻ đóng sẵn.
    await a.reload()
    await settings(a, 'models')
    const claude = a.getByRole('button', { name: /^Claude Code trên máy này/ })
    await expect(claude).toBeVisible({ timeout: 30_000 })
    await expect(claude).toContainText('Claude Max · bản 2.1.260')
    await expect(claude).toHaveAttribute('aria-expanded', 'false')
    const grok = a.getByRole('button', { name: /^Grok Build trên máy này/ })
    await expect(grok).toContainText('SuperGrok · bản 1.4.0')
    await expect(a.getByRole('button', { name: /^Copilot CLI trên máy này/ })).toBeVisible()
    await both(a, 'the-dong')
    await claude.click()
    await expect(a.getByText('opus[1m]')).toBeVisible()
    await expect(a.getByText(/Nội dung đi tới Anthropic theo tài khoản của bạn/)).toBeVisible()
    await both(a, 'the-mo')
    await claude.click()

    // Danh mục và cách cài.
    await a.getByRole('button', { name: 'Thêm nhà cung cấp' }).click()
    const list = a.locator('.prov-list').filter({ hasText: 'Trên máy này' })
    await list.scrollIntoViewIfNeeded()
    await expect(list.getByRole('button', { name: /^Muse Code/ })).toContainText('Chưa thấy trên máy')
    await expect(list.getByRole('button', { name: /^Grok Build/ })).toContainText('Trên máy này')
    await both(a, 'danh-muc')
    await list.getByRole('button', { name: /^OpenCode/ }).click()
    await expect(a.getByText('1. Cài OpenCode trên máy này')).toBeVisible()
    await expect(a.getByText('opencode auth login')).toBeVisible()
    await both(a, 'cach-cai')
    await a.keyboard.press('Escape')

    // Bộ chọn model theo nhóm, chạy bằng Grok qua CLI giả.
    await a.goto(new URL(a.url()).pathname)
    await a.getByRole('button', { name: /^Model:/ }).click()
    await expect(a.getByText('Trên máy này · Claude Code', { exact: true })).toBeVisible()
    await expect(a.getByText('Trên máy này · Grok Build', { exact: true })).toBeVisible()
    await both(a, 'bo-chon')
    await a.getByRole('option', { name: /grok-5-mini/ }).click()

    await expect(a.getByRole('button', { name: 'Model: grok-5-mini' })).toBeVisible()
    await a.getByLabel('Tin nhắn', { exact: true }).fill('CHẠY lệnh giúp mình')
    await a.keyboard.press('Enter')
    const t = a.locator('.transcript')
    await expect(t.getByText('Chạy bằng Grok Build')).toBeVisible({ timeout: 30_000 })
    await expect(t.getByText('Sẽ tính vào hạn mức gói SuperGrok của bạn')).toBeVisible()
    await both(a, 'the-duyet')
    await t.getByRole('button', { name: 'Cho phép một lần' }).click()
    await expect(t.getByText('Đã chạy xong.')).toBeVisible({ timeout: 30_000 })
    await both(a, 'chat-xong')

    // Màn Máy tính: mỗi CLI một dòng.
    await settings(a, 'computers')
    await expect(a.getByText('Claude Code 2.1.260 · Claude Max · đã đăng nhập')).toBeVisible({ timeout: 30_000 })
    await expect(a.getByText(/Grok Build 1\.4\.0 · SuperGrok · đã đăng nhập/)).toBeVisible()
    await both(a, 'may-tinh')

    // Điện thoại: danh mục không vỡ.
    await a.setViewportSize({ width: 390, height: 844 })
    await settings(a, 'models')
    await expect(a.getByRole('button', { name: /^Claude Code trên máy này/ })).toBeVisible({ timeout: 30_000 })
    await a.screenshot({ path: join(SHOTS, 'the-dong-dien-thoai.png') })
    const width = await a.evaluate(() => document.documentElement.scrollWidth)
    expect(width).toBeLessThanOrEqual(390)
    await ctx.close()
  } finally {
    hand?.kill('SIGKILL')
    fake.close()
  }
})
