import type { Rpc } from './rpc.ts'

/** Phần RPC cần dùng. */
export type PushRpc = { push: Pick<Rpc['push'], 'subscribe' | 'unsubscribe'> }

export type PushState = 'unconfigured' | 'unsupported' | 'needs-install' | 'blocked' | 'off' | 'on'

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
const installed = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

const keyBytes = (b64url: string) => Uint8Array.from(atob(b64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
/** Đăng ký gắn với khoá VAPID lúc tạo: máy chủ đổi khoá thì đăng ký cũ không nhận được nữa. */
const madeWith = (sub: PushSubscription, publicKey: string) => {
  const used = sub.options.applicationServerKey
  return !used || String(new Uint8Array(used)) === String(keyBytes(publicKey))
}

const current = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() ?? null

/** Trạng thái của thiết bị này. Không xin quyền gì. */
export async function pushState(publicKey: string | null): Promise<PushState> {
  if (!publicKey) return 'unconfigured'
  // iPhone chỉ cho web push khi Aris đã nằm trên màn hình chính.
  if (isIos() && !installed()) return 'needs-install'
  if (!supported()) return 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  const sub = Notification.permission === 'granted' ? await current() : null
  return sub && madeWith(sub, publicKey) ? 'on' : 'off'
}

function deviceLabel(): string {
  const ua = navigator.userAgent
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : 'Safari'
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Linux'
  return `${browser} trên ${os}`
}

async function register(rpc: PushRpc, sub: PushSubscription): Promise<void> {
  const j = sub.toJSON()
  await rpc.push.subscribe({ endpoint: sub.endpoint, p256dh: j.keys!.p256dh!, auth: j.keys!.auth!, label: deviceLabel() })
}

/** Chỉ gọi từ thao tác bấm của người dùng: đây là chỗ duy nhất xin quyền thông báo. */
export async function enablePush(rpc: PushRpc, publicKey: string): Promise<PushState> {
  if (await Notification.requestPermission() !== 'granted') return pushState(publicKey)
  await navigator.serviceWorker.register('/sw.js')
  const reg = await navigator.serviceWorker.ready
  const old = await reg.pushManager.getSubscription()
  const keep = old && madeWith(old, publicKey) ? old : null
  if (old && !keep) await old.unsubscribe()
  const sub = keep ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) })
  try { await register(rpc, sub) } catch (e) { await sub.unsubscribe(); throw e }
  return 'on'
}

export async function disablePush(rpc: PushRpc): Promise<void> {
  if (!supported()) return
  const sub = await current()
  if (!sub) return
  // Máy chủ không trả lời thì vẫn huỷ ở trình duyệt: endpoint chết ngay, máy chủ dọn dòng ở lần gửi sau (410).
  try { await rpc.push.unsubscribe({ endpoint: sub.endpoint }) } finally { await sub.unsubscribe() }
}

/** Mở app: thiết bị đang bật được gắn với tài khoản đang đăng nhập (cùng trình duyệt có thể vừa đổi người). */
export async function syncPush(rpc: PushRpc): Promise<void> {
  if (!supported() || Notification.permission !== 'granted') return
  const sub = await current()
  if (sub) await register(rpc, sub)
}
