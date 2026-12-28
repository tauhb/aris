import { BrowserWindow, screen, shell } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { DesktopConfig } from './config.ts'
import { externalAllowed, sameOrigin, throttle } from './nav-guard.ts'

/** Gốc gói (dev: apps/desktop; đóng gói: app.asar). */
export const ROOT = join(import.meta.dirname, '..')
export const asset = (name: string) => join(ROOT, 'build', name)
const ERROR_PAGE = join(ROOT, 'static', 'error.html')
const SWITCH_SERVER_PAGE = join(ROOT, 'static', 'switch-server.html')
const ERROR_PAGE_URL = pathToFileURL(ERROR_PAGE).href
const SWITCH_SERVER_URL = pathToFileURL(SWITCH_SERVER_PAGE).href

const APP_PATH = /^\/(app|admin)(\/|$|\?)/

/** Link ngoài: chỉ http/https/mailto, mở bằng trình duyệt của máy. */
export function openOutside(url: string) {
  if (externalAllowed(url)) void shell.openExternal(url)
}

/** Trang tĩnh của app gọi main bằng điều hướng `aris-local://<việc>?…`, bị chặn ở will-navigate. */
function localAction(url: string): { action: string; params: URLSearchParams } | null {
  if (!url.startsWith('aris-local://')) return null
  try {
    const u = new URL(url)
    return { action: u.hostname, params: u.searchParams }
  } catch { return null }
}

/** Kích thước đã lưu; bỏ vị trí nếu không còn nằm trên màn hình nào (rút màn phụ). */
function restoreBounds(b: DesktopConfig['bounds']) {
  if (!b) return { width: 1280, height: 820 }
  const size = { width: Math.max(800, b.width), height: Math.max(560, b.height) }
  if (b.x === undefined || b.y === undefined) return size
  const r = { x: b.x, y: b.y, ...size }
  const visible = screen.getAllDisplays().some(({ workArea: a }) => r.x < a.x + a.width && r.x + r.width > a.x && r.y < a.y + a.height && r.y + r.height > a.y)
  return visible ? r : size
}

export function createMainWindow(o: {
  server: string
  url: string
  bounds: DesktopConfig['bounds']
  version: string
  icon?: string
  /** Bản đóng gói tắt hẳn DevTools (chống lừa dán mã vào DevTools). */
  devTools: boolean
  onLocal(action: string): void
  onBounds(b: { x: number; y: number; width: number; height: number }): void
  onPath(path: string): void
}): BrowserWindow {
  const win = new BrowserWindow({
    title: 'aris',
    minWidth: 800,
    minHeight: 560,
    ...restoreBounds(o.bounds),
    ...(o.icon ? { icon: o.icon } : {}),
    webPreferences: {
      preload: join(ROOT, 'dist', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: o.devTools,
      additionalArguments: [`--aris-server=${o.server}`, `--aris-version=${o.version}`],
    },
  })
  const wc = win.webContents
  win.on('page-title-updated', (e) => e.preventDefault())

  // Trang (hay mã nhúng) tự mở trình duyệt: tối đa 1 lần mỗi giây, quá thì bỏ.
  const allowOutside = throttle(1000)
  const openFromPage = (url: string) => { if (allowOutside()) openOutside(url) }

  wc.on('will-navigate', (e) => {
    // will-navigate chỉ bắn cho khung chính (khung con dùng will-frame-navigate); giữ kiểm cho chắc.
    if (!e.isMainFrame) { if (!sameOrigin(e.url, o.server)) e.preventDefault(); return }
    const local = localAction(e.url)
    // aris-local:// chỉ có nghĩa khi cửa sổ đang ở trang lỗi của app; trang máy chủ gọi thì chỉ bị chặn.
    if (local && wc.getURL().startsWith(ERROR_PAGE_URL)) {
      e.preventDefault()
      o.onLocal(local.action)
      return
    }
    if (!wc.getURL().startsWith(ERROR_PAGE_URL) && sameOrigin(e.url, o.server)) return
    e.preventDefault()
    openFromPage(e.url)
  })
  wc.on('will-redirect', (e) => {
    if (sameOrigin(e.url, o.server)) return
    e.preventDefault()
    // Khung con chuyển hướng sang origin khác: chỉ chặn, không bật trình duyệt.
    if (e.isMainFrame) openFromPage(e.url)
  })
  // Không mở cửa sổ mới trong app: link ngoài (kể cả tệp tải ở /api/desktop/dl/) mở bằng trình duyệt.
  wc.setWindowOpenHandler(({ url }) => {
    openFromPage(url)
    return { action: 'deny' }
  })
  wc.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || url.startsWith('file:')) return
    showError(win, o.server)
  })

  const savePath = (url: string) => {
    if (!sameOrigin(url, o.server)) return
    const u = new URL(url)
    const p = `${u.pathname}${u.search}`
    if (APP_PATH.test(p)) o.onPath(p)
  }
  wc.on('did-navigate', (_e, url) => savePath(url))
  wc.on('did-navigate-in-page', (_e, url, isMainFrame) => { if (isMainFrame) savePath(url) })

  let t: ReturnType<typeof setTimeout> | undefined
  const saveBounds = () => {
    clearTimeout(t)
    t = setTimeout(() => { if (!win.isDestroyed()) o.onBounds(win.getNormalBounds()) }, 500)
  }
  win.on('resize', saveBounds)
  win.on('move', saveBounds)

  void win.loadURL(o.url)
  return win
}

export function showError(win: BrowserWindow, server: string) {
  void win.loadFile(ERROR_PAGE, { query: { o: server } })
}

/** Hộp "Đổi máy chủ…": cửa sổ con tĩnh, không preload; form điều hướng aris-local://save?server=… */
export function openServerDialog(parent: BrowserWindow, current: string, validate: (raw: string) => Promise<string | null>, done: (origin: string) => void) {
  const d = new BrowserWindow({
    parent,
    modal: true,
    width: 400,
    height: 220,
    useContentSize: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: 'Đổi máy chủ…',
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
  })
  d.setMenu(null)
  const wc = d.webContents
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-redirect', (e) => e.preventDefault())
  wc.on('will-navigate', async (e) => {
    e.preventDefault()
    const local = localAction(e.url)
    if (!local || !wc.getURL().startsWith(SWITCH_SERVER_URL)) return
    // 'huy' / 'luu': tên cũ, vẫn nhận.
    if (local.action === 'cancel' || local.action === 'huy') { d.close(); return }
    if (local.action !== 'save' && local.action !== 'luu') return
    const origin = await validate(local.params.get('server') ?? '')
    if (d.isDestroyed()) return
    if (!origin) {
      // Chuỗi cố định, không chèn gì người gõ.
      void wc.executeJavaScript('window.showError && window.showError()')
      return
    }
    d.close()
    done(origin)
  })
  d.once('ready-to-show', () => d.show())
  void d.loadFile(SWITCH_SERVER_PAGE, { query: { v: current } })
}
