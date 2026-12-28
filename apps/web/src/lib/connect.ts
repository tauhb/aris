import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'

/** Đường dẫn bắt đầu nối một nguồn: api chuyển sang trang đăng nhập của nhà cung cấp (hay nối thẳng máy chủ không cần đăng nhập). */
export const connectStartUrl = (connectorId: string) => `/api/connect/start?connector=${encodeURIComponent(connectorId)}`

const FEATURES = 'popup,width=520,height=680'
export const POPUP_BLOCKED = 'Trình duyệt chặn cửa sổ đăng nhập. Cho phép cửa sổ bật lên cho aris rồi bấm lại.'

/**
 * Mở cửa sổ đăng nhập. Gọi ngay trong lúc bấm (trình duyệt chỉ cho mở cửa sổ khi người bấm); đường dẫn chưa có (cần hỏi máy chủ trước,
 * như app Composio) thì mở cửa sổ trống rồi đặt đường dẫn sau bằng `go`. Bị chặn thì trả null.
 */
export function openConnectWindow(url?: string): { go(url: string): void; close(): void } | null {
  const w = window.open(url ?? 'about:blank', 'aris-connect', FEATURES)
  if (!w) return null
  return { go: (u) => { w.location.href = u }, close: () => w.close() }
}

/** Tin trang trả về gửi về cửa sổ aris khi nối xong. Chỉ nhận từ đúng origin của aris và đúng dạng. */
export function isConnectedMessage(e: MessageEvent): e is MessageEvent<{ type: 'aris-connected'; connectorId: string }> {
  return e.origin === window.location.origin && (e.data as { type?: unknown } | null)?.type === 'aris-connected'
}

/** Nghe tin "đã nối" từ cửa sổ đăng nhập: làm mới danh sách kết nối (và kết nối trong ngăn bot), rồi gọi `onConnected` nếu có. */
export function useConnectedListener(onConnected?: (connectorId: string) => void) {
  const qc = useQueryClient()
  const cb = useRef(onConnected)
  cb.current = onConnected
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (!isConnectedMessage(e)) return
      void qc.invalidateQueries({ queryKey: ['connections'] })
      void qc.invalidateQueries({ queryKey: ['bot-connections'] })
      cb.current?.(String(e.data.connectorId ?? ''))
    }
    window.addEventListener('message', on)
    return () => window.removeEventListener('message', on)
  }, [qc])
}

type Kind = 'google_gmail' | 'google_calendar' | 'google_drive' | 'composio_app' | 'mcp' | 'openapi' | 'graphql'
/** Biểu tượng chung theo loại nguồn (không tải logo từ ngoài). */
export const iconOfKind = (kind: Kind | string) => (kind === 'google_gmail' ? 'mail' : kind === 'google_calendar' ? 'calendar' : kind === 'google_drive' ? 'file' : kind === 'mcp' ? 'server' : kind === 'openapi' || kind === 'graphql' ? 'code' : 'apps')

/** Câu mô tả nguồn trên thẻ Nối. */
export function connectorBlurb(kind: Kind | string | undefined, byKey = false): string {
  if (byKey) return 'Máy chủ MCP, đăng nhập bằng khoá API của bạn'
  if (kind === 'google_gmail') return 'Đọc, tìm và gửi thư từ hộp thư của bạn'
  if (kind === 'google_calendar') return 'Xem và tạo lịch trên Lịch Google của bạn'
  if (kind === 'google_drive') return 'Chỉ dùng cho Kho kiến thức: đọc thư mục bạn chọn để đồng bộ.'
  if (kind === 'composio_app') return 'Nối qua Composio bằng tài khoản của bạn'
  if (kind === 'openapi' || kind === 'graphql') return 'Nguồn API, bấm Nhập khoá để dùng khoá của bạn'
  return 'Máy chủ MCP, đăng nhập bằng tài khoản của bạn'
}

/** "hôm nay", "hôm qua", hay ngày/tháng. */
export function dayLabel(d: Date | string): string {
  const t = new Date(d), now = new Date()
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(now) - day(t)) / 86_400_000)
  if (diff === 0) return 'hôm nay'
  if (diff === 1) return 'hôm qua'
  return `${String(t.getDate()).padStart(2, '0')}/${String(t.getMonth() + 1).padStart(2, '0')}`
}

/** Câu khi không biết nguồn đăng nhập bằng cách nào (danh sách kết nối lỗi hay không có nguồn): không mở cửa sổ đăng nhập sai. */
export const UNKNOWN_CONNECT = 'Chưa biết cách nối nguồn này. Mở Skills và Kết nối → Kết nối của tôi để nối.'
