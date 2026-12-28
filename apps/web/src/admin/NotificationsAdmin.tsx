import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { NOTIFICATION_CHANNELS, NOTIFICATION_TYPES, type NotificationChannel } from '@aris/contracts'
import { useRpc } from '../lib/rpc.ts'
import { PrefTable, type PrefCell } from '../settings/Notifications.tsx'

const HOURS = Array.from({ length: 24 }, (_, h) => h)

export function NotificationsAdmin() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['admin-notification-prefs'], queryFn: () => rpc.admin.notifications.prefs({}) })
  const done = () => void qc.invalidateQueries({ queryKey: ['admin-notification-prefs'] })
  const set = useMutation({ mutationFn: (c: PrefCell) => rpc.admin.notifications.setPref({ type: c.type, channel: c.channel as NotificationChannel, enabled: !c.enabled }), onSuccess: done })
  const hour = useMutation({ mutationFn: (h: number) => rpc.admin.notifications.setDigestHour({ hour: h }), onSuccess: done })
  const d = q.data
  return (
    <section className="adm-view">
      <div className="adm-head"><div><h1 className="adm-h">Thông báo</h1><p className="adm-sub">Mặc định cho cả công ty. Ai chưa tự chỉnh thì theo bảng này.</p></div></div>
      {q.isPending && <p className="adm-empty">Đang tải…</p>}
      {d && (
        <>
          <div className="nt-cards">
            <div className="nt-card">
              <span className="nt-hint">Máy chủ email</span>
              <b>{d.emailConfigured ? 'Đã cấu hình' : 'Chưa cấu hình'}</b>
              <span className="nt-hint">{d.emailFailed7d} thư lỗi trong 7 ngày</span>
            </div>
            <div className="nt-card">
              <label htmlFor="nt-digest" className="nt-hint">Giờ gửi email tóm tắt</label>
              <select id="nt-digest" value={d.digestHour} onChange={(e) => hour.mutate(Number(e.target.value))}>
                {HOURS.map((h) => <option key={h} value={h}>{`${h}:00`}</option>)}
              </select>
              <span className="nt-hint">Theo múi giờ công ty ({d.timezone})</span>
            </div>
          </div>
          <PrefTable types={NOTIFICATION_TYPES} channels={NOTIFICATION_CHANNELS.filter((c) => d.cells.some((x) => x.channel === c))} cells={d.cells} onToggle={(c) => set.mutate(c)} />
          <div className="nt-card dashed"><b>Kênh của công ty</b><span className="nt-hint">Ngoài trong app và email, cột Kênh chat gửi tin riêng qua kênh Thành viên mà từng người đã nối.</span></div>
        </>
      )}
    </section>
  )
}
