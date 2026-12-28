import '../styles/admin-memory-review.css'
import { useId } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'

/** Giá trị của lựa chọn mờ khi khoá của Model phụ đã xoá hay hỏng; không gửi lên máy chủ. */
const UNUSABLE = '__unusable'
const KEY = ['admin', 'memory-review']

/** Thẻ "Model phụ" ở Tổng quan (NC2): model rẻ cho tóm tắt hội thoại và việc nền. Đổi là lưu ngay. */
export function HelperModelCard() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const q = useQuery({ queryKey: KEY, queryFn: () => rpc.admin.memoryReview.get({}) })
  const set = useMutation({
    mutationFn: (patch: { helperModel?: string | null; chatSuggest?: boolean }) => rpc.admin.memoryReview.set(patch),
    onSuccess: (r) => { qc.setQueryData(KEY, r); void qc.invalidateQueries({ queryKey: ['admin', 'overview'] }) },
  })
  const d = q.data
  const value = !d ? '' : !d.helperUsable ? UNUSABLE : d.helperModel ?? ''
  return (
    <section className="adm-card mrv-card" aria-label="Model phụ">
      <header><h2>Model phụ</h2></header>
      <div className="mrv-adm-row">
        <label htmlFor={`${id}-m`} className="adm-faint">Dùng cho tóm tắt hội thoại và việc nền. Nên chọn model rẻ.</label>
        <select id={`${id}-m`} value={value} disabled={!d || set.isPending} onChange={(e) => { if (e.target.value !== UNUSABLE) set.mutate({ helperModel: e.target.value || null }) }}>
          {d && !d.helperUsable && <option value={UNUSABLE} disabled>Không dùng được, đang theo model của bot</option>}
          <option value="">Theo model của bot</option>
          {d?.models.map((m) => <option key={m.ref} value={m.ref}>{m.label}</option>)}
        </select>
      </div>
      <p className="adm-faint small">Tin nhóm không gọi bot nào cũng được gửi tới model này để chọn bot trả lời.</p>
      <div className="adm-row-box mrv-suggest">
        <span className="adm-li-t"><b id={`${id}-s`}>Gợi ý bước tiếp sau mỗi câu trả lời</b><span className="adm-faint">Tối đa 3 nút dưới câu trả lời trong chat riêng. Dùng Model phụ, tính vào Usage loại "Gợi ý".</span></span>
        <input type="checkbox" className="switch" role="switch" aria-labelledby={`${id}-s`} aria-checked={!!d?.chatSuggest} checked={!!d?.chatSuggest} disabled={!d || set.isPending} onChange={(e) => set.mutate({ chatSuggest: e.target.checked })} />
      </div>
      {d && d.chatSuggest && (!d.helperModel || !d.helperUsable) && <p className="adm-faint small">Gợi ý bước tiếp cần chọn Model phụ ở trên.</p>}
      {set.isError && <p className="form-error small" role="alert">{(set.error as Error).message}</p>}
    </section>
  )
}
