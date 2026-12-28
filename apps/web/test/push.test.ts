import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { disablePush, enablePush, pushState, syncPush, type PushRpc } from '../src/lib/push.ts'

const ENDPOINT = 'https://push.example.com/abc'
const calls: Array<[string, unknown]> = []
const rpc: PushRpc = {
  push: {
    subscribe: async (i) => { calls.push(['subscribe', i]); return { ok: true as const } },
    unsubscribe: async (i) => { calls.push(['unsubscribe', i]); return { ok: true as const } },
  },
}

/** Trình duyệt giả: đủ phần lib/push.ts dùng. */
function browser(o: { subKey?: string; permission?: NotificationPermission; subscribed?: boolean; ios?: boolean; standalone?: boolean; support?: boolean; grant?: NotificationPermission } = {}) {
  calls.length = 0
  let sub: unknown = o.subscribed ? makeSub() : null
  function makeSub() {
    return { endpoint: ENDPOINT, options: { applicationServerKey: new TextEncoder().encode(o.subKey ?? 'ABC').buffer }, toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: 'P', auth: 'A' } }), unsubscribe: async () => { sub = null; return true } }
  }
  const registration = { pushManager: { getSubscription: async () => sub, subscribe: vi.fn(async () => (sub = makeSub())) } }
  const permission = { value: o.permission ?? 'default' }
  const requestPermission = vi.fn(async () => (permission.value = o.grant ?? 'granted'))
  vi.stubGlobal('navigator', {
    userAgent: o.ios ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605 Safari' : 'Mozilla/5.0 (Macintosh) Chrome/130',
    maxTouchPoints: o.ios ? 5 : 0,
    standalone: o.standalone ?? false,
    ...(o.support === false ? {} : { serviceWorker: { register: vi.fn(async () => registration), ready: Promise.resolve(registration), getRegistration: async () => registration } }),
  })
  vi.stubGlobal('window', { ...(o.support === false ? {} : { PushManager: class {}, Notification: {} }), matchMedia: () => ({ matches: o.standalone ?? false }) })
  if (o.support !== false) vi.stubGlobal('Notification', { get permission() { return permission.value }, requestPermission })
  return { registration, requestPermission }
}
afterEach(() => { vi.unstubAllGlobals() })

describe('pushState', () => {
  it('máy chủ chưa cấu hình', async () => { browser(); expect(await pushState(null)).toBe('unconfigured') })
  it('iPhone chưa thêm vào màn hình chính', async () => { browser({ ios: true, support: false }); expect(await pushState('KEY')).toBe('needs-install') })
  it('trình duyệt không hỗ trợ', async () => { browser({ support: false }); expect(await pushState('KEY')).toBe('unsupported') })
  it('bị trình duyệt chặn', async () => { browser({ permission: 'denied' }); expect(await pushState('KEY')).toBe('blocked') })
  it('chưa bật và đang bật', async () => {
    browser(); expect(await pushState('KEY')).toBe('off')
    browser({ permission: 'granted', subscribed: true }); expect(await pushState('QUJD')).toBe('on')
  })
  it('máy chủ đã đổi khoá VAPID: đăng ký cũ không nhận được nữa nên là đang tắt; bật lại thì đăng ký theo khoá mới', async () => {
    const b = browser({ permission: 'granted', subscribed: true, subKey: 'cu' })
    expect(await pushState('QUJD')).toBe('off')
    await enablePush(rpc, 'QUJD')
    expect(b.registration.pushManager.subscribe).toHaveBeenCalledTimes(1)
  })
})

describe('bật, tắt, đồng bộ', () => {
  it('chỉ xin quyền khi gọi enablePush; đăng ký gửi endpoint và khoá lên máy chủ', async () => {
    const b = browser()
    await pushState('QUJD')
    await syncPush(rpc)
    expect(b.requestPermission).not.toHaveBeenCalled()
    expect(calls).toEqual([])
    expect(await enablePush(rpc, 'QUJD')).toBe('on')
    expect(b.requestPermission).toHaveBeenCalledTimes(1)
    expect(calls).toEqual([['subscribe', { endpoint: ENDPOINT, p256dh: 'P', auth: 'A', label: 'Chrome trên Mac' }]])
  })
  it('người dùng từ chối quyền thì không đăng ký', async () => {
    browser({ grant: 'denied' })
    expect(await enablePush(rpc, 'QUJD')).toBe('blocked')
    expect(calls).toEqual([])
  })
  it('tắt: gỡ ở máy chủ và ở trình duyệt', async () => {
    const b = browser({ permission: 'granted', subscribed: true })
    await disablePush(rpc)
    expect(calls).toEqual([['unsubscribe', { endpoint: ENDPOINT }]])
    expect(await b.registration.pushManager.getSubscription()).toBeNull()
  })
  it('đăng xuất khi máy chủ không trả lời: vẫn huỷ ở trình duyệt, thiết bị không nhận thông báo của người cũ', async () => {
    const b = browser({ permission: 'granted', subscribed: true })
    const down: PushRpc = { push: { ...rpc.push, unsubscribe: async () => { throw new Error('mất mạng') } } }
    await expect(disablePush(down)).rejects.toThrow('mất mạng')
    expect(await b.registration.pushManager.getSubscription()).toBeNull()
  })
  it('mở app: thiết bị đang bật được gắn lại với tài khoản hiện tại', async () => {
    browser({ permission: 'granted', subscribed: true })
    await syncPush(rpc)
    expect(calls.map((c) => c[0])).toEqual(['subscribe'])
  })
})

describe('service worker', () => {
  const load = () => {
    const on: Record<string, (e: never) => void> = {}
    const opened: string[] = [], shown: Array<[string, Record<string, unknown>]> = []
    const self = {
      addEventListener: (name: string, fn: (e: never) => void) => { on[name] = fn },
      skipWaiting: () => {},
      location: { origin: 'https://aris.vn' },
      registration: { showNotification: async (t: string, o: Record<string, unknown>) => { shown.push([t, o]) } },
      clients: { claim: async () => {}, matchAll: async () => [], openWindow: async (u: string) => { opened.push(u) } },
    }
    new Function('self', readFileSync(join(__dirname, '../public/sw.js'), 'utf8'))(self)
    const fire = async (name: string, e: Record<string, unknown>) => { let done: Promise<unknown> | undefined; on[name]!({ ...e, waitUntil: (p: Promise<unknown>) => { done = p } } as never); await done }
    return { on, opened, shown, fire }
  }
  it('không có fetch handler: không cache, không giữ người dùng ở bản web cũ', () => {
    expect(load().on.fetch).toBeUndefined()
  })
  it('push hiện thông báo; bấm vào thì mở trang', async () => {
    const sw = load()
    await sw.fire('push', { data: { json: () => ({ title: 'Lan đang chờ bạn duyệt', body: 'Chat riêng', link: '/app/waiting?card=m1', tag: 't' }) } })
    expect(sw.shown).toMatchObject([['Lan đang chờ bạn duyệt', { body: 'Chat riêng', tag: 't', data: { link: '/app/waiting?card=m1' } }]])
    await sw.fire('notificationclick', { notification: { close: () => {}, data: { link: '/app/waiting?card=m1' } } })
    expect(sw.opened).toEqual(['https://aris.vn/app/waiting?card=m1'])
  })
  it('cùng tag (thẻ mới của cùng lượt) vẫn rung lại, không thay im lặng thông báo cũ', async () => {
    const sw = load()
    await sw.fire('push', { data: { json: () => ({ title: 'x', tag: 't' }) } })
    expect(sw.shown[0]![1]).toMatchObject({ tag: 't', renotify: true })
    // Có renotify mà thiếu tag thì showNotification ném TypeError.
    await sw.fire('push', { data: { json: () => ({ title: 'x' }) } })
    expect(sw.shown[1]![1].renotify).toBe(false)
  })
  it('link ra ngoài origin thì bỏ qua', async () => {
    const sw = load()
    await sw.fire('notificationclick', { notification: { close: () => {}, data: { link: 'https://evil.example/x' } } })
    expect(sw.opened).toEqual([])
  })
})
