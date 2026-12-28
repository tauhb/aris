import { contextBridge, ipcRenderer } from 'electron'
import { asUpdate, makeApi } from './preload-api.ts'

// Sandbox: preload này được gộp thành một tệp CommonJS (scripts/build-preload.mjs).
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? ''
const server = arg('aris-server')

// Chỉ phơi trên đúng origin máy chủ đang dùng; trang khác (trang lỗi file://, origin lạ) không có gì.
if (server && location.origin === server) {
  const send = (ch: string, v: unknown) => { if (ch === 'badge') ipcRenderer.send('badge', v) }
  const on = (ch: string, f: (v: unknown) => void) => {
    if (ch !== 'update') return () => {}
    const l = (_e: unknown, v: unknown) => f(v)
    ipcRenderer.on('update', l)
    return () => { ipcRenderer.removeListener('update', l) }
  }
  contextBridge.exposeInMainWorld('arisDesktop', makeApi({ version: arg('aris-version'), send, on, initialUpdate: asUpdate(ipcRenderer.sendSync('update-now')) }))
  // Bấm thông báo web: notify.ts gọi window.focus(); Electron không tự hiện cửa sổ đang ẩn nên báo main (kênh nội bộ, không phơi cho trang).
  window.addEventListener('focus', () => { ipcRenderer.send('show') })
}
