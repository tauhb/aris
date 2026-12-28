import { useEffect, useState } from 'react'
import { ROOM, type RoomPatchT, type RoomT } from '@aris/contracts'
import { initial } from '../components/Avatar.tsx'
import { Icon } from '../components/Icon.tsx'
import { AUTO_OPTIONS, autoValue, parseAuto, ROOM_TEXT } from './labels.ts'

/**
 * Cài đặt phòng dùng chung (bản vẽ e3-phong-*): chế độ nghe (khuôn .seg chia đều), dòng nhắc privacy mode Telegram, hướng dẫn phòng (lưu khi rời ô),
 * người gửi tự động (một ô chọn gộp chính sách + N giờ) và danh sách đang coi là tự động có nút bỏ đánh dấu.
 * onListenAll: nhóm Thành viên — chọn "Mọi tin" mở hộp xác nhận thay vì đổi ngay.
 */
export function RoomFields({ room, busy, onPatch, onUnmark, listen = true, onListenAll }: { room: RoomT; busy: boolean; onPatch(p: RoomPatchT): void; onUnmark(contactId: string): void; listen?: boolean; onListenAll?(): void }) {
  const edit = room.canEdit && !busy
  const [ins, setIns] = useState(room.instructions)
  useEffect(() => { setIns(room.instructions) }, [room.instructions])
  return (
    <>
      {listen && (
        <fieldset className="seg ib-room-seg" aria-label="Chế độ nghe">
          {(['mention', 'all'] as const).map((v) => (
            <button key={v} type="button" aria-pressed={room.listen === v} disabled={!edit}
              onClick={() => { if (room.listen === v) return; if (v === 'all' && onListenAll) onListenAll(); else onPatch({ listen: v }) }}>{v === 'mention' ? 'Chỉ khi được nhắc' : 'Mọi tin'}</button>
          ))}
        </fieldset>
      )}
      {listen && room.privacyHint && <p className="ib-room-hint"><Icon name="warn" />{ROOM_TEXT.privacy}</p>}
      <label className="ib-room-l" htmlFor={`ri-${room.id}`}>Hướng dẫn phòng</label>
      <textarea id={`ri-${room.id}`} className="ib-room-ins" rows={3} maxLength={ROOM.instructionsMax} value={ins} disabled={!edit} placeholder={ROOM_TEXT.insHolder}
        onChange={(e) => setIns(e.target.value)} onBlur={() => { if (ins !== room.instructions) onPatch({ instructions: ins }) }} />
      <label className="ib-room-l" htmlFor={`ra-${room.id}`}>Người gửi tự động</label>
      <span className="ib-room-select">
        <select id={`ra-${room.id}`} value={autoValue(room)} disabled={!edit} onChange={(e) => onPatch(parseAuto(e.target.value))}>
          {AUTO_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <Icon name="down" />
      </span>
      {room.automated.map((a) => (
        <div key={a.contactId} className="ib-room-auto">
          <span className="ib-ava" aria-hidden="true">{initial(a.name)}</span>
          <span className="n">{a.name}</span>
          {room.canEdit && <button type="button" className="icon-btn" aria-label={`Bỏ đánh dấu ${a.name}`} disabled={busy} onClick={() => onUnmark(a.contactId)}><Icon name="x" /></button>}
        </div>
      ))}
    </>
  )
}
