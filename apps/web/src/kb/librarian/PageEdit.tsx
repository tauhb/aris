// apps/web/src/kb/librarian/PageEdit.tsx
// NC6b: sửa trang (bản vẽ "4. Sửa trang"). Gửi kèm số bản đang sửa (chốt lúc mở form); bản đã đổi thì máy chủ trả CONFLICT, màn hiện câu lỗi và giữ chữ đã gõ.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useState } from 'react'
import { kbLibPath, navigate } from '../../lib/route.ts'
import { useRpc } from '../../lib/rpc.ts'
import { errText } from '../types.ts'
import { LibFrame } from './LibFrame.tsx'
import type { LibProps } from './PageView.tsx'
import { libKey } from './types.ts'

export function PageEdit({ collection: c, sourceId, admin = false }: LibProps) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const q = useQuery({ queryKey: libKey(c.id, 'page', sourceId), queryFn: () => rpc.kb.librarian.page({ sourceId }), retry: false })
  const [form, setForm] = useState<{ title: string; body: string; base: number } | null>(null)
  const [note, setNote] = useState('')
  // Chốt tiêu đề, nội dung và số bản một lần lúc tải xong: tải lại nền không được đổi số bản đang sửa (mất phát hiện xung đột) hay ghi đè chữ đang gõ.
  useEffect(() => { if (q.data && !form) setForm({ title: q.data.title, body: q.data.body, base: q.data.revision }) }, [q.data, form])
  const read = kbLibPath(c.id, { page: sourceId, view: 'read' }, admin)
  const save = useMutation({
    mutationFn: () => rpc.kb.librarian.editPage({ sourceId, title: form!.title, body: form!.body, baseRevision: form!.base, ...(note.trim() ? { note: note.trim() } : {}) }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['kb-lib', c.id] }); navigate(read) },
  })
  const title = q.data?.title ?? 'Sửa trang'
  return (
    <LibFrame collection={c} admin={admin} title="Sửa trang" back={read} backLabel="Trang wiki" className="lib-edit"
      trail={[{ text: 'Trang wiki', to: kbLibPath(c.id, { tab: 'pages' }, admin) }, { text: title, to: read }, { text: 'Sửa' }]}>
      <p className="lib-note" role="note">Sau khi anh sửa, Thủ thư chỉ đề xuất, không tự ghi đè trang này. Muốn Thủ thư viết lại như cũ thì bấm "Trả lại cho Thủ thư" ở trang.</p>
      {q.isError && <div className="kb-load-err" role="alert"><span>{errText(q.error)}</span></div>}
      {!form ? (!q.isError && <p className="muted">Đang tải…</p>) : (
        <form onSubmit={(e) => { e.preventDefault(); if (!save.isPending) save.mutate() }}>
          <div className="field"><label htmlFor={`${id}t`}>Tiêu đề</label><input id={`${id}t`} value={form.title} maxLength={200} onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
          <div className="field"><label htmlFor={`${id}b`}>Nội dung (Markdown)</label><textarea id={`${id}b`} className="kb-md" rows={16} value={form.body} maxLength={200_000} onChange={(e) => { setForm({ ...form, body: e.target.value }); save.reset() }} /></div>
          <p className="lib-hint">Giữ các dấu [^1], [^2] để chú thích còn trỏ về nguồn. Dấu mới anh tự gõ hiện như chữ thường. Tối đa 200.000 ký tự · đang dùng {form.body.length.toLocaleString('vi-VN')}.</p>
          <div className="field"><label htmlFor={`${id}n`}>Ghi chú bản sửa (không bắt buộc)</label><input id={`${id}n`} value={note} maxLength={200} placeholder="Ví dụ: thêm số tổng đài đại lý" onChange={(e) => setNote(e.target.value)} /></div>
          {save.error && <p className="form-error" role="alert">{errText(save.error)}</p>}
          <div className="lib-actions lib-end">
            <button type="button" className="cmp-btn" disabled={save.isPending} onClick={() => navigate(read)}>Huỷ</button>
            <button type="submit" className="btn-primary" disabled={save.isPending || !form.body.trim() || !form.title.trim()}>Lưu bản {form.base + 1}</button>
          </div>
        </form>
      )}
    </LibFrame>
  )
}
