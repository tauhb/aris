// Service worker của Aris: chỉ nhận thông báo đẩy và mở trang. Không có fetch handler và không cache gì,
// để không ai kẹt ở bản web cũ.
self.addEventListener('install', () => { self.skipWaiting() })
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()) })

self.addEventListener('push', (e) => {
  const d = e.data?.json() ?? {}
  // Thẻ mới của cùng lượt dùng lại tag cũ: không có renotify thì trình duyệt thay chữ mà không báo.
  e.waitUntil(self.registration.showNotification(d.title ?? 'Aris', { body: d.body ?? '', tag: d.tag, renotify: !!d.tag, data: { link: d.link ?? '/app/waiting' }, icon: '/icon-192.png' }))
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = new URL(e.notification.data?.link ?? '/app/waiting', self.location.origin)
  if (url.origin !== self.location.origin) return
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (all) => {
    const tab = all[0]
    if (!tab) return self.clients.openWindow(url.href)
    try {
      await tab.focus()
      await tab.navigate(url.href)
    } catch {
      // Tab chưa do service worker này quản thì navigate bị từ chối: mở cửa sổ mới.
      await self.clients.openWindow(url.href)
    }
  }))
})
