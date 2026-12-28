import type { HandoffReason, InboxFilterT, InboxThreadT } from '@aris/contracts'
import { initial } from '../components/Avatar.tsx'
import { ChannelLogo } from '../components/ChannelLogo.tsx'
import { fmtListTime } from '../lib/time.ts'
import { stateLabel, TABS } from './labels.ts'

/** Tab gạch chân (cuộn ngang, mờ ở mép phải) và dòng hội thoại; cột ngoài do Inbox vẽ. */
export function ThreadList({ channelNames, filter, onFilter, reason = '', reasons = [], onReason, data, loading, activeId, onOpen, more, query = '', onClearQuery }: {
  /** Có từ 2 kênh: nhãn kênh theo id (trùng tên thì kèm số che) để dòng hội thoại kèm tên kênh; null thì không hiện. */
  channelNames: Map<string, string> | null
  filter: InboxFilterT; onFilter(f: InboxFilterT): void
  /** NC4: lý do đang lọc ('' là mọi lý do), các lý do đang có (mã, nhãn) và hàm chọn; chỉ ở tab Cần người. */
  reason?: HandoffReason | ''; reasons?: Array<[HandoffReason, string]>; onReason?(r: HandoffReason | ''): void
  activeId: string | null; onOpen(id: string): void
  data: { items: InboxThreadT[]; counts: Partial<Record<InboxFilterT, number>> } | undefined
  /** Đang tải trang đầu. */
  loading?: boolean
  /** Còn trang sau (con trỏ thời gian). */
  more: { busy: boolean; load(): void } | null
  query?: string; onClearQuery?(): void
}) {
  return (
    <>
      <div className="ib-tabs" role="tablist">
        {TABS.map(([k, label]) => {
          const n = data?.counts[k] ?? 0
          return (
            <button key={k} type="button" role="tab" aria-selected={k === filter} className={k === filter ? 'on' : undefined} onClick={() => onFilter(k)}>
              {label}{n > 0 && k !== 'all' ? <span className="visually-hidden"> ({n})</span> : null}
            </button>
          )
        })}
      </div>
      {filter === 'needs' && reasons.length > 0 && (
        <fieldset className="care-chips" aria-label="Lọc theo lý do">
          <button type="button" aria-pressed={!reason} onClick={() => onReason?.('')}>Mọi lý do</button>
          {reasons.map(([k, label]) => <button key={k} type="button" aria-pressed={reason === k} onClick={() => onReason?.(k)}>{label}</button>)}
        </fieldset>
      )}
      <div className="ib-rows">
        {loading && <p className="psec-empty ib-none">Đang tải…</p>}
        {data && !data.items.length && (query
          ? <div className="list-none-wrap"><p className="list-none">Không có khách nào khớp</p><button type="button" className="text-act" onClick={onClearQuery}>Xoá tìm kiếm</button></div>
          : <p className="psec-empty ib-none">Chưa có hội thoại nào.</p>)}
        {data?.items.map((t) => {
          // NC4: hội thoại Cần người có lý do thì nhãn lý do thay dòng xem trước; "Cần người" chung không lặp lại.
          const lab = stateLabel(t)
          const showLab = lab && !(t.reasonLabel && lab.text === 'Cần người')
          return (
            <a key={t.id} href={`/app/inbox/${t.id}`} className="ib-row" aria-current={t.id === activeId ? 'page' : undefined}
              onClick={(e) => { e.preventDefault(); onOpen(t.id) }}>
              {t.avatarFileId ? <img className="ib-ava" src={`/api/files/${t.avatarFileId}`} alt="" /> : <span className="ib-ava" aria-hidden="true">{initial(t.title)}</span>}
              <span className="name"><span className="n">{t.title}</span><ChannelLogo kind={t.channelKind} size={16} />{t.channelKind === 'zalo_oa' ? <span className="ib-ch">Zalo OA</span> : t.channelKind === 'web_widget' ? <span className="ib-ch">Website</span> : t.channelKind === 'zalo_bot' ? <span className="ib-ch">{channelNames ? `Zalo Bot · ${channelNames.get(t.channelId) ?? t.channelName}` : 'Zalo Bot'}</span> : channelNames && <span className="ib-ch">{channelNames.get(t.channelId) ?? t.channelName}</span>}</span>
              <time>{t.lastAt ? fmtListTime(new Date(t.lastAt)) : ''}</time>
              {t.reasonLabel
                ? <span className="care-row-reason"><i aria-hidden="true" />{t.reasonLabel}</span>
                : <span className="preview">{t.lastText ?? ''}</span>}
              {t.reminded && t.needsHuman ? <span className="care-row-reminded">Đã nhắc</span> : showLab ? <span className={`ib-state ${lab.tone}`}>{lab.text}</span> : t.unread ? <span className="ib-dot"><span className="visually-hidden">Chưa đọc</span></span> : null}
            </a>
          )
        })}
        {more && <button type="button" className="p-all ib-more" disabled={more.busy} onClick={more.load}>Tải thêm</button>}
      </div>
    </>
  )
}
