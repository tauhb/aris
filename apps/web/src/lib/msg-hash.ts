import { navigate } from './route.ts'

/** Neo tới tin: `#msg-<id>` hoặc `#msg-<id>@<seq>` (kết quả tìm tin kèm seq để tải trang quanh tin cũ). */
export const msgHash = (id: string, seq?: number) => `#msg-${id}${seq ? `@${seq}` : ''}`
export function parseMsgHash(hash: string): { id: string; seq: number | null } | null {
  const m = /^#msg-([^@]+)(?:@(\d+))?$/.exec(hash)
  return m ? { id: m[1]!, seq: m[2] ? Number(m[2]) : null } : null
}

const flashing = new Map<HTMLElement, ReturnType<typeof setTimeout>>()
/** Cuộn tin vào giữa màn và nháy viền 2 giây (`.msg-flash`). Gọi lại cùng tin thì chạy lại từ đầu. Trả false khi tin chưa có trong trang. */
export function revealMessage(id: string): boolean {
  const el = document.getElementById(`msg-${id}`)
  if (!el) return false
  el.scrollIntoView?.({ block: 'center' })
  clearTimeout(flashing.get(el))
  el.classList.remove('msg-flash')
  void el.offsetWidth // reflow để animation chạy lại
  el.classList.add('msg-flash')
  flashing.set(el, setTimeout(() => { el.classList.remove('msg-flash'); flashing.delete(el) }, 2000))
  return true
}

/** Đi tới đường dẫn (có thể kèm `#msg-…`). Cùng trang thì pushState không bắn hashchange nên tự bắn để hook và Transcript chạy lại. */
export function openPath(path: string) {
  const same = path.split('#')[0] === location.pathname + location.search
  navigate(path)
  if (same) window.dispatchEvent(new HashChangeEvent('hashchange'))
}
