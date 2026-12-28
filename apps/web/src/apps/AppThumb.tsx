import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'

/** Khung xem trước nội bộ: sandbox không same-origin (CSP của máy chủ chặn mạng ra ngoài). */
export const previewSrc = (pageId: string, versionId: string) => `/app-preview/${pageId}/${versionId}`

/** Trang và các bản của nó (apps.get); dùng chung khoá với trang chi tiết để không đọc hai lần. */
export function useAppPage(pageId: string, enabled = true) {
  const rpc = useRpc()
  return useQuery({ queryKey: ['app', pageId], queryFn: () => rpc.apps.get({ pageId }), enabled, staleTime: 60_000, refetchOnWindowFocus: false })
}

/** Chỉ bật đọc khi phần tử gần vào màn hình (lười); không có IntersectionObserver (jsdom) thì bật ngay. */
function useNear(): [React.RefObject<HTMLDivElement | null>, boolean] {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    const el = ref.current
    if (near || !el) return
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setNear(true); io.disconnect() } }, { rootMargin: '200px' })
    io.observe(el)
    return () => io.disconnect()
  }, [near])
  return [ref, near]
}

/**
 * Ảnh nhỏ của trang: iframe 1280 rộng thu nhỏ, không bắt chuột, tải lười. Bản `n` (mặc định bản mới nhất) được tìm trong danh sách bản
 * vì khung xem trước cần id bản.
 */
export function AppThumb({ pageId, n, title, size = 'sm' }: { pageId: string; n?: number; title: string; size?: 'sm' | 'md' }) {
  const [ref, near] = useNear()
  const q = useAppPage(pageId, near)
  const want = q.data ? n ?? q.data.page.latestVersion : undefined
  const v = q.data ? q.data.versions.find((x) => x.n === want) : undefined
  return (
    <div ref={ref} className={`app-thumb ${size}`} aria-hidden="true">
      {q.data && !v && <span className="app-thumb-gone">Bản {want} không còn</span>}
      {v && <iframe src={previewSrc(pageId, v.id)} title={`Xem trước ${title}`} sandbox="allow-scripts allow-modals" referrerPolicy="no-referrer" loading="lazy" tabIndex={-1} />}
    </div>
  )
}
