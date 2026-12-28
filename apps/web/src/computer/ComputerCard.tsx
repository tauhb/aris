import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { navigate } from '../lib/route.ts'
import { PanelSec } from '../shell/PanelSec.tsx'

const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`)
const hhmm = (d: Date) => new Date(d).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })

/** Đánh thức máy đang ngủ: gọi restart, máy dừng thì khởi động. */
export function useWake(botId: string) {
  const rpc = useRpc(); const qc = useQueryClient()
  return useMutation({ mutationFn: (computerId: string) => rpc.computer.restart({ computerId }), onSettled: () => qc.invalidateQueries({ queryKey: ['computer', botId] }) })
}

type Status = Awaited<ReturnType<ReturnType<typeof useRpc>['computer']['status']>>

/** Trạng thái máy của bot; màn máy và section Máy tính dùng chung một query. */
export function useComputerStatus(botId: string) {
  const rpc = useRpc()
  return useQuery({ queryKey: ['computer', botId], queryFn: () => rpc.computer.status({ botId }), refetchInterval: 5000, refetchIntervalInBackground: false })
}

const hasFrame = (s: Status) => !!s.frameFileId && s.frameComputerId === s.computerId
/** Máy ngoài chưa có ảnh chụp thì không có gì để hiện ở chỗ màn máy. */
export const hasScreen = (s: Status) => !s.external || hasFrame(s)
const statusText = (s: Status) => s.external
  ? (s.online ? 'Đang nối' : 'Mất kết nối')
  : !s.online ? 'Đang ngủ' : s.lease ? (s.lease.mine ? 'Bạn đang điều khiển' : `${s.lease.userName} đang điều khiển`) : 'Đang chạy'
const StatusDot = ({ s }: { s: Status }) => <span className={`pc-state ${s.online ? 'on' : ''}`}><span className="dot" />{statusText(s)}</span>

/** Màn máy trên đỉnh ngăn bot, chỗ của linh vật (bản vẽ 3F). Máy ngoài chỉ có ảnh chụp gần nhất, không có nút. */
export function ComputerScreen({ botId, botName }: { botId: string; botName: string }) {
  const rpc = useRpc()
  const st = useComputerStatus(botId)
  const take = useMutation({ mutationFn: () => rpc.computer.take({ botId }), onSuccess: () => navigate(`/app/${botId}/computer`) })
  const wake = useWake(botId)
  const s = st.data
  if (!s) return null
  if (s.external) {
    return (
      <div className="pc-card pc-view">
        <div className="pc-view-head"><StatusDot s={s} /></div>
        {hasFrame(s) && <img className="pc-ext-shot" src={`/api/files/${s.frameFileId}`} alt={`Ảnh chụp trình duyệt gần nhất của ${botName}`} />}
      </div>
    )
  }
  const busy = s.lease && !s.lease.mine
  return (
    <div className="pc-card pc-view">
      <div className="pc-view-head"><StatusDot s={s} /></div>
      <button type="button" className={`pc-thumb${s.online ? '' : ' pc-slept'}`} aria-label={`Mở màn hình máy ${botName} toàn cửa sổ`} onClick={() => navigate(`/app/${botId}/computer`)}>
        {hasFrame(s) ? <img src={`/api/files/${s.frameFileId}`} alt="" /> : s.online && <span className="pc-empty">Chưa có ảnh màn hình</span>}
        {!s.online && <span className="pc-slept-msg"><span><b>Máy đang ngủ</b>Thức khi {botName} cần, hoặc khi bạn mở</span></span>}
      </button>
      {!s.online ? (
        <div className="pc-acts">
          <button type="button" className="ghost" disabled={!s.canControl || !s.computerId || wake.isPending} onClick={() => wake.mutate(s.computerId!)}><Icon name="power" />Đánh thức</button>
          {!s.canControl && <p className="pc-wake-note">Chỉ chủ bot hoặc quản trị space đánh thức được máy. {botName} tự thức khi cần.</p>}
        </div>
      ) : <div className="pc-acts">
        <button type="button" className="ghost" onClick={() => navigate(`/app/${botId}/computer`)}><Icon name="expand" />Xem</button>
        <button type="button" className="ghost" disabled={!s.canControl || !!busy || take.isPending} title={!s.canControl ? 'Cần quyền quản trị space' : undefined}
          onClick={() => (s.lease?.mine ? navigate(`/app/${botId}/computer`) : take.mutate())}><Icon name="hand" />Điều khiển</button>
      </div>}
      {(take.error ?? wake.error) && <p className="form-error" role="alert">{((take.error ?? wake.error) as Error).message}</p>}
    </div>
  )
}

/** Section Máy tính trong tab Hoạt động: việc đang làm, Phiên hôm nay, Tệp mới; màn máy nằm trên đỉnh ngăn. */
export function ComputerCard({ botId, botName, defaultOpen = true }: { botId: string; botName: string; defaultOpen?: boolean }) {
  const s = useComputerStatus(botId).data
  if (!s) return null
  const now = s.activity && <div className="pc-now"><b>{s.activity.text}</b><span>thao tác cuối {hhmm(s.activity.at)}</span></div>
  const ext = s.external
  if (ext) {
    return (
      <PanelSec title="Máy tính" defaultOpen={defaultOpen} meta={<StatusDot s={s} />}>
        <div className="pc-card">
          <dl className="pc-dl">
            <dt>Máy</dt><dd>{ext.name}</dd>
            <dt>Loại</dt><dd>{ext.target === 'remote' ? 'VPS' : 'Mac'} · không có màn xem</dd>
          </dl>
          {now}
          {!s.online && <p className="muted small">{botName} sẽ làm theo lựa chọn khi máy mất kết nối trong Cài đặt → Máy tính.</p>}
        </div>
      </PanelSec>
    )
  }
  return (
    <PanelSec title="Máy tính" defaultOpen={defaultOpen} meta={<StatusDot s={s} />}>
      <div className="pc-card">
        {now}
        <section className="pc-sub" aria-label="Phiên hôm nay">
          <span className="pc-sub-h">Phiên hôm nay{s.today.actions > 0 && <button type="button" className="p-all" onClick={() => navigate(`/app/${botId}/replay`)}>Xem lại</button>}</span>
          <dl className="pc-dl">
            <dt>Thao tác</dt><dd>{s.today.actions}</dd>
            <dt>Ảnh mốc</dt><dd>{s.today.frames}</dd>
            <dt>Thời gian dùng máy</dt><dd>{s.today.minutes} phút</dd>
          </dl>
        </section>
        {s.files.length > 0 && (
          <section className="pc-sub" aria-label="Tệp mới trong máy">
            <span className="pc-sub-h">Tệp mới trong máy</span>
            <ul className="pc-files">{s.files.map((f) => <li key={f.path}><span>{f.path}</span><span>{fmtSize(f.size)}</span></li>)}</ul>
          </section>
        )}
      </div>
    </PanelSec>
  )
}
