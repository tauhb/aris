import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { app, type BrowserWindow, dialog, type IpcMainEvent, ipcMain, Menu, type MenuItemConstructorOptions, nativeImage, net, session, Tray } from 'electron'
import { type DesktopConfig, readConfig, writeConfig } from './config.ts'
import { linkFromArgv, parseDeepLink } from './deeplink.ts'
import type { DesktopUpdate } from './preload-api.ts'
import { externalAllowed } from './nav-guard.ts'
import { normalizeServer } from './server-url.ts'
import { type TrayItem, trayItems } from './tray-menu.ts'
import { updateSource } from './update-check.ts'
import { startUpdater } from './updater.ts'
import { asset, createMainWindow, openOutside, openServerDialog } from './windows.ts'

const DEFAULT_SERVER = 'http://localhost:5190'
const PERMISSIONS = new Set(['notifications', 'media', 'clipboard-sanitized-write'])
const isMac = process.platform === 'darwin'
// Địa chỉ gắn lúc đóng gói: script dist truyền -c.extraMetadata.arisServer, electron-builder ghi vào package.json trong gói.
const pkg = createRequire(import.meta.url)('../package.json') as { arisServer?: string }
/** Địa chỉ gắn lúc build: máy chủ mặc định và là nguồn cập nhật duy nhất (không theo máy chủ người dùng đổi sang). */
const BUILD_SERVER = normalizeServer(pkg.arisServer ?? DEFAULT_SERVER) ?? DEFAULT_SERVER

let cfg: DesktopConfig = { server: null, bounds: null, lastPath: null }
let server = DEFAULT_SERVER
let win: BrowserWindow | null = null
let tray: Tray | null = null
let count = 0
let quitting = false
let updater: ReturnType<typeof startUpdater> | null = null
const pendingLinks: string[] = []

const cfgPath = () => join(app.getPath('userData'), 'aris-desktop.json')
function loadConfig() {
  let text: string | null = null
  try { text = readFileSync(cfgPath(), 'utf8') } catch {}
  cfg = readConfig(text)
}
function saveConfig(patch: Partial<DesktopConfig>) {
  cfg = { ...cfg, ...patch }
  try { writeFileSync(cfgPath(), writeConfig(cfg)) } catch {}
}

const startUrl = () => `${server}${cfg.lastPath ?? '/app'}`
const appIcon = () => (app.isPackaged ? undefined : asset('icon.png'))

function showWin() {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function createWindow() {
  win = createMainWindow({
    server,
    url: startUrl(),
    bounds: cfg.bounds,
    version: app.getVersion(),
    icon: appIcon(),
    devTools: !app.isPackaged,
    onLocal: (action) => {
      if (action === 'retry') void win?.loadURL(startUrl())
      if (action === 'switch-server') changeServer()
    },
    onBounds: (bounds) => saveConfig({ bounds }),
    onPath: (lastPath) => saveConfig({ lastPath }),
  })
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    win?.hide()
  })
}

/** Đổi máy chủ: lưu, tạo lại cửa sổ chính để preload nhận origin mới. */
function switchServer(origin: string) {
  if (origin === server) { void win?.loadURL(startUrl()); showWin(); return }
  saveConfig({ server: origin, lastPath: null })
  server = origin
  const old = win
  createWindow()
  old?.destroy()
  setCount(0)
  updater?.reset()
}

async function isAris(origin: string): Promise<boolean> {
  try {
    const r = await net.fetch(`${origin}/api/desktop/info`, { signal: AbortSignal.timeout(5000) })
    if (!r.ok) return false
    const j = (await r.json()) as { app?: unknown }
    return j?.app === 'aris'
  } catch { return false }
}

function changeServer() {
  if (!win) return
  showWin()
  openServerDialog(win, server, async (raw) => {
    const origin = normalizeServer(raw)
    return origin && (await isAris(origin)) ? origin : null
  }, switchServer)
}

async function handleLink(url: string) {
  if (!win) { pendingLinks.push(url); return }
  const link = parseDeepLink(url)
  if (!link) return
  if (link.kind === 'open') {
    void win.loadURL(`${server}${link.path}`)
    showWin()
    return
  }
  showWin()
  if (link.origin === server) return
  const icon = appIcon()
  const r = await dialog.showMessageBox(win, {
    type: 'question',
    message: `Kết nối app với aris tại ${link.origin}?`,
    buttons: ['Kết nối', 'Huỷ'],
    defaultId: 0,
    cancelId: 1,
    ...(icon ? { icon: nativeImage.createFromPath(icon) } : {}),
  })
  if (r.response !== 0) return
  // Như hộp Đổi máy chủ…: phải là máy chủ aris mới lưu; sai thì báo và giữ máy chủ cũ.
  if (!(await isAris(link.origin))) {
    if (win) await dialog.showMessageBox(win, { type: 'warning', message: 'Không phải máy chủ aris', buttons: ['OK'] })
    return
  }
  switchServer(link.origin)
}

function setCount(n: number) {
  count = n
  if (isMac) app.dock?.setBadge(n ? String(n) : '')
  else win?.setOverlayIcon(n ? nativeImage.createFromPath(asset('badge.png')) : null, n ? `${n} việc chờ bạn` : '')
  refreshTray()
}

function onUpdateChange(u: DesktopUpdate | null) {
  if (win && !win.isDestroyed()) win.webContents.send('update', u)
  refreshTray()
}

async function onTray(id: TrayItem['id']) {
  if (id === 'open') showWin()
  const u = updater?.current()
  if (id === 'update' && u) openOutside(u.url)
  // Windows: có bản thì electron-updater tự tải và cài khi thoát; không có thì báo như Mac.
  if (id === 'check' && updater && !(await updater.check())) void dialog.showMessageBox({ type: 'info', message: 'Bạn đang dùng bản mới nhất' })
  if (id === 'login') app.setLoginItemSettings({ openAtLogin: !app.getLoginItemSettings().openAtLogin })
  if (id === 'quit') app.quit()
  refreshTray()
}

function refreshTray() {
  if (!tray) return
  const items = trayItems({ count, update: updater?.current() ?? null, openAtLogin: app.getLoginItemSettings().openAtLogin })
  const template: MenuItemConstructorOptions[] = items.map((i) =>
    i.id === 'sep'
      ? { type: 'separator' }
      : { label: i.label, enabled: i.enabled ?? true, ...(i.id === 'login' ? { type: 'checkbox', checked: Boolean(i.checked) } : {}), click: () => { void onTray(i.id) } },
  )
  tray.setContextMenu(Menu.buildFromTemplate(template))
}

function createTray() {
  const img = nativeImage.createFromPath(asset(isMac ? 'tray-Template.png' : 'icon.ico'))
  if (isMac) img.setTemplateImage(true)
  tray = new Tray(img)
  tray.setToolTip('aris')
  if (!isMac) tray.on('click', showWin)
  refreshTray()
}

function createMenu() {
  const change: MenuItemConstructorOptions = { label: 'Đổi máy chủ…', click: changeServer }
  const sep: MenuItemConstructorOptions = { type: 'separator' }
  const first: MenuItemConstructorOptions = isMac
    ? { label: 'aris', submenu: [{ role: 'about' }, sep, change, sep, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, sep, { role: 'quit' }] }
    : { label: 'aris', submenu: [change, sep, { role: 'quit', label: 'Thoát' }] }
  // Bản đóng gói: menu View không có Toggle Developer Tools (webPreferences.devTools cũng tắt).
  const view: MenuItemConstructorOptions = app.isPackaged
    ? { label: 'View', submenu: [{ role: 'reload' }, { role: 'forceReload' }, sep, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, sep, { role: 'togglefullscreen' }] }
    : { role: 'viewMenu' }
  Menu.setApplicationMenu(Menu.buildFromTemplate([first, { role: 'editMenu' }, view, { role: 'windowMenu' }]))
}

/** Quyền trình duyệt: chỉ thông báo, micro/camera, chép vào bộ nhớ tạm, và chỉ cho origin máy chủ. */
function setPermissions() {
  const originOf = (url: string) => { try { return new URL(url).origin } catch { return '' } }
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, details) => {
    const fromServerPage = originOf(details.requestingUrl) === server
    // Giao thức ngoài: thường will-navigate đã chặn và mở bằng shell.openExternal; còn lọt tới đây thì chỉ cho mailto:.
    if (permission === 'openExternal') {
      const url = 'externalURL' in details ? String(details.externalURL ?? '') : ''
      cb(fromServerPage && url.startsWith('mailto:') && externalAllowed(url))
      return
    }
    cb(PERMISSIONS.has(permission) && fromServerPage)
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => PERMISSIONS.has(permission) && originOf(requestingOrigin) === server)
}

/** IPC chỉ nhận từ khung chính của cửa sổ chính, đang ở đúng origin máy chủ. */
const fromServer = (e: IpcMainEvent) => !!win && e.sender === win.webContents && !!e.senderFrame && e.senderFrame === win.webContents.mainFrame && e.senderFrame.origin === server

function setIpc() {
  ipcMain.on('badge', (e, n: unknown) => {
    if (!fromServer(e)) return
    setCount(typeof n === 'number' && Number.isInteger(n) && n > 0 ? Math.min(n, 99_999) : 0)
  })
  ipcMain.on('show', (e) => { if (fromServer(e)) showWin() })
  ipcMain.on('update-now', (e) => { e.returnValue = fromServer(e) ? (updater?.current() ?? null) : null })
}

function main() {
  if (!app.requestSingleInstanceLock()) { app.quit(); return }
  app.on('second-instance', (_e, argv) => {
    showWin()
    const link = linkFromArgv(argv)
    if (link) void handleLink(link)
  })
  // Mac gửi link qua open-url, có thể trước khi app sẵn sàng.
  app.on('open-url', (e, url) => { e.preventDefault(); void handleLink(url) })
  app.on('before-quit', () => { quitting = true })
  app.on('activate', showWin)
  // Bấm thông báo của máy làm app thành app đang dùng; window.focus() của web không tự hiện cửa sổ đang ẩn (đã thử trên Mac).
  app.on('did-become-active', () => { if (win && !win.isVisible()) showWin() })
  app.on('window-all-closed', () => {})
  // Bản dev (electron .) không đăng ký giao thức để khỏi gắn aris:// vào Electron chung của máy.
  // Windows: đăng ký `aris.exe -- "%1"` để link không chèn được cờ Chromium/Node (đọc lại bằng linkFromArgv).
  if (app.isPackaged) {
    if (process.platform === 'win32') app.setAsDefaultProtocolClient('aris', process.execPath, ['--'])
    else app.setAsDefaultProtocolClient('aris')
  }

  void app.whenReady().then(() => {
    loadConfig()
    server = cfg.server ?? normalizeServer(process.env.ARIS_DESKTOP_SERVER ?? BUILD_SERVER) ?? BUILD_SERVER
    if (!app.isPackaged && isMac) app.dock?.setIcon(asset('icon.png'))
    setPermissions()
    setIpc()
    createMenu()
    createWindow()
    createTray()
    // Bản đóng gói thiếu arisServer (gọi thẳng electron-builder, không qua script dist): không có nguồn cập nhật tin được — tắt updater.
    if (!app.isPackaged || pkg.arisServer) updater = startUpdater({ source: () => updateSource(BUILD_SERVER, server), onChange: onUpdateChange })
    const argLink = linkFromArgv(process.argv)
    if (argLink) pendingLinks.push(argLink)
    for (const l of pendingLinks.splice(0)) void handleLink(l)
  })
}

main()
