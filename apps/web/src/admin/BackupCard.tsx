import { useQuery } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'
import { when } from './util.ts'

const size = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} GB` : `${(bytes / 1024 ** 2).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} MB`

/** Thẻ Sao lưu ở Tổng quan (bản tự cài, chỉ chủ công ty): lần cuối, dung lượng, đích và cảnh báo. */
export function BackupCard() {
  const rpc = useRpc()
  // Quản trị không phải chủ nhận 403: không hiện thẻ, không thử lại.
  const d = useQuery({ queryKey: ['admin', 'backup'], queryFn: () => rpc.admin.backup.status({}), retry: false }).data
  if (!d?.enabled) return null
  const failed = d.lastRun && !d.lastRun.ok
  return (
    <section className="adm-card mrv-card" aria-label="Sao lưu">
      <header><h2>Sao lưu</h2></header>
      <div className="mrv-adm-row">
        <span className="adm-li-t"><b>Bản gần nhất</b><span className="adm-faint">Mỗi ngày lúc 03:00, giữ 14 bản</span></span>
        <span>{d.lastOk ? `${when(d.lastOk.at)}${d.lastOk.bytes === null ? '' : ` · ${size(d.lastOk.bytes)}`}` : 'Chưa có bản nào'}</span>
      </div>
      <div className="mrv-adm-row">
        <span className="adm-li-t"><b>Nơi để</b></span>
        <span>{d.offsite ? 'Trên máy này và kho ngoài' : 'Trên máy này'}</span>
      </div>
      {(failed || d.stale) && <p className="form-error" role="alert">{failed ? `Lượt gần nhất bị lỗi (${d.lastRun!.errorCode ?? 'không rõ'}).` : 'Hơn 36 giờ chưa có bản mới.'}</p>}
      {!d.offsite && <p className="adm-faint">Bản sao lưu chỉ nằm trên máy này: hỏng ổ đĩa là mất cả.</p>}
    </section>
  )
}
