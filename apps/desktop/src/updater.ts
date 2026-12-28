import { app, net } from 'electron'
import type { DesktopUpdate } from './preload-api.ts'
import { newer, parseLatestYml } from './update-check.ts'

const SIX_HOURS = 6 * 60 * 60 * 1000

/**
 * Kiểm bản mới khi mở app và mỗi 6 giờ, nguồn `source()` = `<địa chỉ gắn lúc build>/api/desktop/dl/`
 * (null khi máy chủ đang dùng khác địa chỉ build: không kiểm, không báo, xem `updateSource`).
 * Windows: electron-updater tự tải, cài khi thoát. Mac (chưa ký): đọc latest-mac.yml, báo để người dùng tải .dmg.
 * Lỗi mạng bỏ qua lặng.
 */
export function startUpdater(o: { source: () => string | null; onChange: (u: DesktopUpdate | null) => void }) {
  let current: DesktopUpdate | null = null
  const set = (u: DesktopUpdate | null) => {
    if (u?.version === current?.version && u?.url === current?.url) return
    current = u
    o.onChange(u)
  }
  async function checkMac(base: string): Promise<boolean> {
    try {
      const r = await net.fetch(`${base}latest-mac.yml`, { signal: AbortSignal.timeout(10_000) })
      const y = r.ok ? parseLatestYml(await r.text()) : null
      if (!y || !newer(y.version, app.getVersion())) { set(null); return false }
      // latest-mac.yml trỏ tệp .zip (cho electron-updater); người dùng Mac tải .dmg cùng bản, đúng chip.
      const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
      set({ version: y.version, url: `${base}aris-${y.version}-${arch}.dmg` })
      return true
    } catch { return current !== null }
  }

  async function checkWin(base: string): Promise<boolean> {
    try {
      const { default: eu } = await import('electron-updater')
      const u = eu.autoUpdater
      u.autoDownload = true
      u.autoInstallOnAppQuit = true
      u.removeAllListeners('error')
      u.on('error', () => {})
      u.setFeedURL({ provider: 'generic', url: base })
      const r = await u.checkForUpdates()
      return Boolean(r?.isUpdateAvailable)
    } catch { return false }
  }

  /** Trả true nếu có bản mới hơn bản đang chạy. */
  const check = async () => {
    const base = o.source()
    if (!base) { set(null); return false }
    return process.platform === 'darwin' ? checkMac(base) : checkWin(base)
  }
  void check()
  const timer = setInterval(() => { void check() }, SIX_HOURS)
  return {
    check,
    current: () => current,
    /** Đổi máy chủ: quên bản cũ rồi kiểm lại (chỉ kiểm khi máy chủ mới trùng địa chỉ build). */
    reset: () => { set(null); void check() },
    stop: () => clearInterval(timer),
  }
}
