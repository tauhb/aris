import { Fragment, type JSX } from 'react'
import type { Message } from '@aris/contracts'
import type { Gap, GapProps } from '../chat/anchor.ts'

/** Dòng chia ở chỗ còn khoảng tin chưa tải (sau khi mở tin cũ từ kết quả tìm): bấm để tải thêm một trang. Cùng kiểu vạch chia phiên. */
export function GapDivider({ gap, busy, onLoad }: { gap: Gap; busy?: boolean; onLoad?: (g: Gap) => void }) {
  return (
    <div className="sd">
      <div role="separator" aria-label="Còn tin ở giữa chưa tải" className="sd-line">
        <span className="sd-rule" />
        <span className="sd-pill">
          Còn tin ở giữa chưa tải
          {onLoad && <> · <button type="button" className="sd-link" disabled={busy} onClick={() => onLoad(gap)}>{busy ? 'Đang tải…' : 'Tải thêm'}</button></>}
        </span>
        <span className="sd-rule" />
      </div>
    </div>
  )
}

/** Đặt dòng chia ngay trên tin đầu của đoạn nằm sau khoảng hở. */
export function withGap(m: Message, node: JSX.Element | null, s: Partial<GapProps>): JSX.Element | null {
  const g = s.gaps?.find((x) => x.beforeSeq === m.seq)
  return g ? <Fragment key={m.id}><GapDivider gap={g} busy={s.gapBusy} onLoad={s.loadGap} />{node}</Fragment> : node
}
