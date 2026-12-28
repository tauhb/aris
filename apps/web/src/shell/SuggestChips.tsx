import { useState } from 'react'
import { SUGGEST_MAX } from '@aris/contracts'

/** NC23a: tối đa 3 chip gợi ý bước tiếp dưới tin bot cuối (bản vẽ A4). Bấm chip là gửi đúng câu đó như người gõ. */
export function SuggestChips({ items, onSend }: { items: string[]; onSend: (text: string) => void | Promise<unknown> }) {
  // Bấm rồi thì khoá cả hàng đến khi tin mới làm hàng biến mất, tránh gửi đôi; gửi lỗi (onSend ném hoặc reject) thì mở khoá lại.
  const [sent, setSent] = useState(false)
  const shown = items.map((t) => t.trim()).filter(Boolean).slice(0, SUGGEST_MAX)
  if (shown.length === 0) return null
  return (
    <div className="sg-chips" role="group" aria-label="Gợi ý bước tiếp">
      {shown.map((t, i) => (
        <button key={`${i}-${t}`} type="button" className="sg-chip" disabled={sent} onClick={() => { setSent(true); void (async () => { try { await onSend(t) } catch { setSent(false) } })() }}>{t}</button>
      ))}
    </div>
  )
}
