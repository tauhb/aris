import '../styles/care.css'
import { useState } from 'react'
import type { InboxThreadDetailT } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { MQ, useMedia } from '../lib/useMedia.ts'

type Handoff = NonNullable<InboxThreadDetailT['handoff']>
const hhmm = (d: Date) => new Date(d).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })

/**
 * Thẻ "Bot chuyển cho bạn" ở cuối khung hội thoại tới khi người trực trả lời (bản vẽ N1, N2, N10).
 * "Dùng câu này" chỉ điền vào ô soạn, không gửi. 390: thu gọn còn lý do + dòng tóm tắt + "Mở tóm tắt".
 */
export function HandoffCard({ handoff, onUse }: { handoff: Handoff; onUse(text: string): void }) {
  const phone = useMedia(MQ.phone)
  const [hidden, setHidden] = useState(false)
  const [open, setOpen] = useState(false)
  if (hidden) return null
  const pending = handoff.briefState === 'pending'
  const collapsed = phone && !open
  const tags = (
    <div className="care-tags">
      <span className="care-reason"><i aria-hidden="true" />{handoff.reasonLabel}</span>
      {handoff.afterHours && <span className="care-chip"><Icon name="clock" />Ngoài giờ</span>}
    </div>
  )
  return (
    <section className={`care-card${collapsed ? ' collapsed' : ''}`} aria-label="Bot chuyển cho bạn">
      <header><span className="care-ico" aria-hidden="true"><Icon name="hand" /></span><b>Bot chuyển cho bạn</b><time dateTime={new Date(handoff.createdAt).toISOString()}>{hhmm(handoff.createdAt)}</time></header>
      {tags}
      {collapsed ? (
        <div className="care-fold">
          <span className="care-oneline">{pending ? 'Đang tóm tắt…' : handoff.summary ?? ''}</span>
          {!pending && (handoff.summary || handoff.suggestedReply) && <button type="button" className="care-more" aria-expanded={false} onClick={() => setOpen(true)}>Mở tóm tắt<Icon name="down" /></button>}
        </div>
      ) : (
        <>
          {pending ? <p className="care-muted">Đang tóm tắt…</p> : handoff.summary && <p>{handoff.summary}</p>}
          {!pending && handoff.suggestedReply && (
            <>
              <span className="care-label">Gợi ý trả lời</span>
              <blockquote className="care-suggest">{handoff.suggestedReply}</blockquote>
              <div className="care-actions">
                <button type="button" className="care-btn primary" onClick={() => onUse(handoff.suggestedReply!)}>Dùng câu này</button>
                <button type="button" className="care-btn" onClick={() => setHidden(true)}>Bỏ qua</button>
              </div>
            </>
          )}
          {handoff.afterHours && <p className="care-muted">Bot đã báo khách: nhân viên trả lời từ giờ mở cửa.</p>}
          {phone && <button type="button" className="care-more" aria-expanded onClick={() => setOpen(false)}>Thu gọn<Icon name="down" /></button>}
        </>
      )}
    </section>
  )
}
