// NC17: vạch chia giữa hai phiên trong dòng chat; bấm để mở ghi chú bàn giao. Không phải tin nhắn: không trả lời, không cảm xúc.
import { useState } from 'react'
import { SESSION_REASON_TEXT, type SessionDividerCard } from '@aris/contracts'
import { hhmm } from '../lib/time.ts'

const p2 = (n: number) => String(n).padStart(2, '0')
const when = (d: Date) => `${p2(d.getDate())}/${p2(d.getMonth() + 1)} ${p2(d.getHours())}:${p2(d.getMinutes())}`

export function SessionDivider({ card, at, botName }: { card: SessionDividerCard; at: Date; botName: string }) {
  const [open, setOpen] = useState(false)
  const has = !!card.handoff?.length
  return (
    <div className="sd">
      <div role="separator" aria-label="Phiên mới" className="sd-line">
        <span className="sd-rule" />
        <span className="sd-pill">
          {card.reason === 'fork' && card.forkFrom
            ? <><b>Phiên mới</b> · rẽ nhánh từ câu trả lời lúc {hhmm(new Date(card.forkFrom.at))} · <button type="button" className="sd-link" onClick={() => { location.hash = `msg-${card.forkFrom!.messageId}` }}>Xem tin</button></>
            : <><b>Phiên mới</b> · {when(new Date(card.startedAt ?? at))} · {SESSION_REASON_TEXT[card.reason]}</>}
          {has && <> · <button type="button" className="sd-link" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? 'Ẩn ghi chú bàn giao' : 'Xem ghi chú bàn giao'}</button></>}
        </span>
        <span className="sd-rule" />
      </div>
      {open && has && (
        <article aria-label="Ghi chú bàn giao" className="sd-note">
          <div className="sd-note-head"><b>Ghi chú bàn giao</b><span>{botName} viết khi mở phiên này</span></div>
          <ul>{card.handoff?.map((l, i) => <li key={i}>{l}</li>)}</ul>
          <p>Cần chi tiết hơn, {botName} tìm lại trong lịch sử các phiên trước.</p>
        </article>
      )}
    </div>
  )
}
