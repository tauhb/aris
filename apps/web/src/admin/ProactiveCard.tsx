import '../styles/admin-memory-review.css'
import { useId } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'
import { Switch } from '../settings/Notifications.tsx'

const KEY = ['admin', 'proactive']

/** Thẻ "Trợ lý chủ động" ở Tổng quan (NC21a): công tắc cả công ty và model kiểm đề xuất. Đổi là lưu ngay. */
export function ProactiveCard() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const q = useQuery({ queryKey: KEY, queryFn: () => rpc.admin.proactive.get() })
  const set = useMutation({
    mutationFn: (i: { enabled: boolean; verifierModel: string | null }) => rpc.admin.proactive.set(i),
    onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
  })
  const d = q.data
  const blocked = !d || set.isPending
  const helperName = d?.helperModel ? d.models.find((m) => m.ref === d.helperModel)?.label ?? d.helperModel : null
  return (
    <section className="adm-card mrv-card" aria-label="Trợ lý chủ động">
      <header><h2>Trợ lý chủ động</h2></header>
      <div className="mrv-adm-row">
        <span className="adm-faint">Mỗi đêm sau 3:30, trợ lý viết báo cáo ngày và tối đa 5 đề xuất cho từng người, có dẫn chứng, qua model thứ hai kiểm.</span>
        <Switch on={d?.enabled ?? false} locked={blocked || (!d.enabled && !d.helperUsable)} label="Bật trợ lý chủ động" onToggle={() => d && set.mutate({ enabled: !d.enabled, verifierModel: d.verifierModel })} />
      </div>
      {d && !d.helperUsable && <p className="adm-faint small">Cần chọn model phụ trước</p>}
      <div className="mrv-adm-row">
        <label htmlFor={`${id}-v`} className="adm-faint">Model kiểm đề xuất</label>
        <select id={`${id}-v`} value={d?.verifierModel ?? ''} disabled={blocked} onChange={(e) => d && set.mutate({ enabled: d.enabled, verifierModel: e.target.value || null })}>
          <option value="">{helperName ? `Dùng model phụ (${helperName})` : 'Chưa chọn model phụ'}</option>
          {d?.models.map((m) => <option key={m.ref} value={m.ref}>{m.label}</option>)}
        </select>
      </div>
      <p className="adm-faint small">Nên chọn model khác model phụ để kiểm độc lập. Để mặc định thì dùng lại model phụ với ngữ cảnh mới.</p>
      {d && (
        <div className="mrv-adm-row">
          <div>
            <div className="adm-faint">Chi phí</div>
            <div>{`Tối đa 3 lượt model mỗi người mỗi đêm · ${d.members} người`}</div>
            <div className="adm-faint small">Tính vào trần của từng người và của công ty. Ai chạm trần thì đêm đó bỏ qua.</div>
          </div>
        </div>
      )}
      <p className="adm-faint small">{`Bản tin sáng gửi lúc ${String(d?.digestHour ?? 8).padStart(2, '0')}:00 (giờ gom thông báo của công ty, sửa ở Quản trị → Thông báo).`}</p>
      {set.isError && <p className="form-error small" role="alert">{(set.error as Error).message}</p>}
    </section>
  )
}
