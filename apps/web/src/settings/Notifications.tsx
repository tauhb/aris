import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { NotificationChannel } from '@aris/contracts'
import { disablePush, enablePush, pushState, type PushState } from '../lib/push.ts'
import { useRpc } from '../lib/rpc.ts'
import { ChatLinks } from './ChatLinks.tsx'

export const CHANNEL_LABEL: Record<string, string> = { in_app: 'Trong app', push: 'Đẩy', email: 'Email', chat: 'Kênh chat' }
export interface PrefCell { type: string; channel: string; enabled: boolean; locked: boolean; changed?: boolean }
export interface PrefType { code: string; label: string; group: string; severity: string; mandatoryInApp: boolean }
const SEV_LABEL: Record<string, string> = { critical: 'Nghiêm trọng', warning: 'Cảnh báo', info: 'Thông tin' }

export function Switch({ on, locked, label, onToggle }: { on: boolean; locked?: boolean; label: string; onToggle(): void }) {
  return <button type="button" role="switch" className={`sw${on ? ' on' : ''}${locked ? ' locked' : ''}`} aria-checked={on} aria-disabled={locked || undefined} aria-label={label} onClick={() => { if (!locked) onToggle() }}><span className="knob" /></button>
}

export function PrefTable({ types, channels, cells, onToggle, showChanged }: { types: PrefType[]; channels: string[]; cells: PrefCell[]; onToggle(c: PrefCell): void; showChanged?: boolean }) {
  const groups = [...new Set(types.map((t) => t.group))]
  return (
    <table className="nt-table">
      <thead><tr><th>Loại</th>{channels.map((c) => <th key={c}>{CHANNEL_LABEL[c] ?? c}</th>)}</tr></thead>
      <tbody>
        {groups.map((g) => [
          <tr key={g}><td colSpan={channels.length + 1} className="nt-group">{g}</td></tr>,
          ...types.filter((t) => t.group === g).map((t) => (
            <tr key={t.code}>
              <td><div className="nt-type">{t.label}</div><div className="nt-hint">{SEV_LABEL[t.severity]}{t.mandatoryInApp ? ' · trong app bắt buộc' : ''}</div></td>
              {channels.map((ch) => {
                const c = cells.find((x) => x.type === t.code && x.channel === ch)!
                return <td key={ch}><span className="nt-cell"><Switch on={c.enabled} locked={c.locked} label={`${t.label}, ${CHANNEL_LABEL[ch] ?? ch}`} onToggle={() => onToggle(c)} />
                  {c.locked && <span className="nt-hint">Luôn bật</span>}{showChanged && c.changed && <span className="nt-changed">Anh đã đổi</span>}</span></td>
              })}
            </tr>
          )),
        ])}
      </tbody>
    </table>
  )
}

/** NC21a: công tắc cá nhân của trợ lý chủ động. Lưu ngay, báo lỗi bằng câu tiếng Việt. */
function TodayPrefBlock() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['today', 'prefs'], queryFn: () => rpc.today.prefs.get() })
  const set = useMutation({
    mutationFn: (enabled: boolean) => rpc.today.prefs.set({ enabled }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['today'] }) },
  })
  return (
    <div className="nt-today">
      <div className="nt-type">Nhận đề xuất và báo cáo mỗi ngày</div>
      <div className="nt-hint">Tắt thì trợ lý không đọc dữ liệu của bạn ban đêm. Thẻ đang chờ và việc dở vẫn hiện ở Hôm nay.</div>
      <Switch on={q.data?.enabled ?? false} locked={!q.data || set.isPending} label="Nhận đề xuất và báo cáo" onToggle={() => q.data && set.mutate(!q.data.enabled)} />
      {set.isError && <p className="form-error small" role="alert">{(set.error as Error).message}</p>}
    </div>
  )
}

const PUSH_HINT: Record<PushState, string> = {
  off: 'Đang tắt. Bật thì máy này báo ngay cả khi bạn không mở Aris.',
  on: 'Đang bật. Máy này báo ngay cả khi bạn không mở Aris; chọn loại được báo ở cột Đẩy.',
  blocked: 'Trình duyệt đang chặn thông báo của trang này. Mở cài đặt trang trong trình duyệt, cho phép Thông báo rồi tải lại.',
  'needs-install': 'Trên iPhone, iPad: mở Aris bằng Safari, bấm Chia sẻ, chọn "Thêm vào MH chính", rồi mở Aris từ biểu tượng vừa thêm để bật.',
  unsupported: 'Trình duyệt này không nhận được thông báo đẩy.',
  unconfigured: 'Máy chủ chưa cấu hình thông báo đẩy. Nhờ người vận hành đặt khoá VAPID.',
}

/** GĐ1: bật thông báo đẩy cho riêng thiết bị đang dùng. Chỉ xin quyền khi người dùng bấm. */
function DevicePushBlock() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const config = useQuery({ queryKey: ['push', 'config'], queryFn: () => rpc.push.config({}) })
  const key = config.data?.publicKey ?? null
  const state = useQuery({ queryKey: ['push', 'state', key], queryFn: () => pushState(key), enabled: !!config.data })
  const toggle = useMutation({
    mutationFn: async () => { if (state.data === 'on') await disablePush(rpc); else await enablePush(rpc, key!) },
    onSettled: () => qc.invalidateQueries({ queryKey: ['push', 'state'] }),
  })
  const usable = state.data === 'on' || state.data === 'off'
  return (
    <div className="nt-today nt-device">
      <div className="nt-type">Thông báo trên thiết bị này</div>
      <div className="nt-hint">{state.data ? PUSH_HINT[state.data] : 'Đang kiểm tra thiết bị…'}{state.data && state.data !== 'on' && <><br />Cột Đẩy bên dưới chỉ có tác dụng trên thiết bị đã bật.</>}</div>
      <Switch on={state.data === 'on'} locked={!usable || toggle.isPending} label="Thông báo trên thiết bị này" onToggle={() => toggle.mutate()} />
      {(config.isError || toggle.isError) && <p className="form-error small" role="alert">Chưa đổi được thông báo trên thiết bị này. Hãy thử lại.</p>}
    </div>
  )
}

export function NotificationSettings() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['notification-prefs'], queryFn: () => rpc.notifications.prefs({}) })
  const done = () => void qc.invalidateQueries({ queryKey: ['notification-prefs'] })
  const set = useMutation({ mutationFn: (c: PrefCell) => rpc.notifications.setPref({ type: c.type, channel: c.channel as NotificationChannel, enabled: !c.enabled }), onSuccess: done })
  const reset = useMutation({ mutationFn: () => rpc.notifications.resetPrefs({}), onSuccess: done })
  return (
    <section className="st-view">
      <div className="st-head">
        <div><h2>Thông báo</h2><p className="sum">Chọn loại nào báo qua kênh nào. Email mức cảnh báo và thông tin gom thành một thư tóm tắt mỗi ngày theo giờ công ty chọn; mức nghiêm trọng gửi ngay. Riêng mục Cần bạn và Máy gửi từng việc một (thông báo đẩy và tin chat sau 45 giây, email sau 10 phút), đã xử lý trước đó thì thôi.</p></div>
        <button type="button" className="btn-secondary" onClick={() => reset.mutate()}>Về mặc định của công ty</button>
      </div>
      <DevicePushBlock />
      {q.isPending && <p className="kn-empty">Đang tải…</p>}
      {q.data && <PrefTable types={q.data.types} channels={q.data.channels} cells={q.data.cells} onToggle={(c) => set.mutate(c)} showChanged />}
      <TodayPrefBlock />
      <ChatLinks />
      <p className="nt-note">Cột Kênh chat gửi tin nhắn riêng qua kênh Telegram, Zalo, Slack hay Lark mà anh đã nối ở khối trên. Email gửi tới địa chỉ đăng nhập của anh.</p>
    </section>
  )
}
