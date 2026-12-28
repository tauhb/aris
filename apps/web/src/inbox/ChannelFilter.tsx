import { type KeyboardEvent, useRef } from 'react'
import { ChannelLogo } from '../components/ChannelLogo.tsx'
import { Icon } from '../components/Icon.tsx'
import { menuArrowKeys } from '../lib/menuKeys.ts'
import { usePopover } from '../lib/usePopover.ts'
import type { ChannelRowT } from '@aris/contracts'
import { channelLabels, channelOption } from '../settings/channels/labels.ts'

type ChannelKind = ChannelRowT['kind']
type Ch = { id: string; kind: ChannelKind; name: string; externalLabel: string | null }

/** Ô lọc kênh ở hộp thư (bản vẽ zalo-hop-thu-loc): nút "Mọi kênh ▾" (GĐ 7A, ở đầu cột khách cạnh ô tìm) mở menu `.menu`, dòng có ô chữ kênh, dòng đang chọn có dấu tick. */
export function ChannelFilter({ channels, value, onChange }: { channels: Ch[]; value: string; onChange(id: string): void }) {
  const pop = usePopover()
  const menu = useRef<HTMLDivElement>(null)
  const cur = channels.find((c) => c.id === value)
  const btn = useRef<HTMLButtonElement>(null)
  // Đóng menu (chọn hoặc Esc) thì trả focus về nút mở.
  const close = () => { pop.setOpen(false); btn.current?.focus() }
  const pick = (id: string) => { close(); onChange(id) }
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close() } else menuArrowKeys(e, menu.current) }
  const rows: Array<{ id: string; kind: Ch['kind'] | null; label: string }> = [{ id: '', kind: null, label: 'Mọi kênh' }, ...channels.map((c) => ({ id: c.id, kind: c.kind, label: channelOption(c) }))]
  return (
    <div className="fallback-wrap ib-channel-wrap" ref={pop.ref}>
      <button ref={btn} type="button" className="ib-channel" aria-label="Kênh" aria-haspopup="menu" aria-expanded={pop.open}
        onClick={() => { pop.setOpen(!pop.open); if (!pop.open) setTimeout(() => (menu.current?.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus(), 0) }}>
        <span>{cur ? channelLabels(channels).get(cur.id) : 'Mọi kênh'}</span><Icon name="down" />
      </button>
      {pop.open && (
        <div className="menu" role="menu" ref={menu} onKeyDown={onKey}>
          {rows.map((r) => (
            <button key={r.id} type="button" role="menuitemradio" aria-checked={r.id === value} onClick={() => pick(r.id)}>
              {r.kind ? <ChannelLogo kind={r.kind} size={20} /> : <Icon name="inbox" />}
              <span>{r.label}</span>{r.id === value && <Icon name="check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
