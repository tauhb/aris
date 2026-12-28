import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'

const lines = (v: string) => v.split('\n').map((x) => x.trim()).filter(Boolean)

/** Thẻ Chính sách (admin-plugin-api-*): công tắc nhân sự tự cài, địa chỉ nội bộ được phép, ghi chú địa chỉ của aris luôn bị chặn. */
export function PolicyCard() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const q = useQuery({ queryKey: ['admin', 'org-policy'], queryFn: () => rpc.admin.orgPolicy.get({}) })
  const [on, setOn] = useState(true)
  const [share, setShare] = useState(false)
  const [text, setText] = useState('')
  // Form (công tắc nhân sự, địa chỉ) theo máy chủ cho tới khi người dùng sửa; đã sửa thì tải lại nền không ghi đè chữ chưa lưu.
  const dirty = useRef(false)
  useEffect(() => { if (q.data && !dirty.current) { setOn(q.data.memberInstall); setText(q.data.internalAllow.join('\n')) } }, [q.data])
  // Công tắc chia sẻ đồng bộ riêng theo máy chủ.
  const serverShare = q.data?.chatShare
  useEffect(() => { if (serverShare !== undefined) setShare(serverShare) }, [serverShare])
  const save = useMutation({
    mutationFn: () => rpc.admin.orgPolicy.set({ memberInstall: on, internalAllow: lines(text) }),
    onSuccess: (r) => { dirty.current = false; setOn(r.memberInstall); setText(r.internalAllow.join('\n')); qc.setQueryData(['admin', 'org-policy'], r); void qc.invalidateQueries({ queryKey: ['admin'] }) },
  })
  // Công tắc chia sẻ hội thoại có hiệu lực ngay (như Model phụ), không chờ nút Lưu của form địa chỉ.
  const toggleShare = useMutation({
    mutationFn: (chatShare: boolean) => rpc.admin.orgPolicy.set({ chatShare }),
    onError: () => { if (serverShare !== undefined) setShare(serverShare) },
    // Chỉ trộn chatShare vào cache: các trường còn lại có thể đang được sửa chưa lưu.
    onSuccess: (r) => { setShare(r.chatShare); qc.setQueryData(['admin', 'org-policy'], (old: typeof r | undefined) => (old ? { ...old, chatShare: r.chatShare } : r)); void qc.invalidateQueries({ queryKey: ['admin', 'overview'] }); void qc.invalidateQueries({ queryKey: ['me'] }) },
  })
  return (
    <section className="adm-card apa-policy" aria-label="Chính sách">
      <header><h2>Chính sách</h2></header>
      <div className="adm-row-box">
        <span className="adm-li-t"><b id={`${id}-t`}>Nhân sự tự cài plugin và thêm nguồn API</b><span className="adm-faint">Tắt thì nhân sự chỉ dùng đồ của công ty.</span></span>
        <input type="checkbox" className="switch" role="switch" aria-labelledby={`${id}-t`} aria-checked={on} checked={on} disabled={!q.data} onChange={(e) => { dirty.current = true; setOn(e.target.checked) }} />
      </div>
      <div className="adm-row-box">
        <span className="adm-li-t"><b id={`${id}-c`}>Cho phép chia sẻ hội thoại bằng link</b><span className="adm-faint">Người dùng tạo link chỉ đọc cho hội thoại của mình. Tắt thì mọi link ngừng mở ngay.</span></span>
        <input type="checkbox" className="switch" role="switch" aria-labelledby={`${id}-c`} aria-checked={share} checked={share} disabled={!q.data || toggleShare.isPending} onChange={(e) => { setShare(e.target.checked); toggleShare.mutate(e.target.checked) }} />
      </div>
      {toggleShare.isError && <p className="form-error small" role="alert">{(toggleShare.error as Error).message}</p>}
      <div className="adm-form">
        <label htmlFor={`${id}-a`}>Địa chỉ nội bộ được phép</label>
        <textarea id={`${id}-a`} className="mono" rows={4} value={text} spellCheck={false} autoComplete="off" aria-invalid={save.isError ? true : undefined} aria-describedby={save.isError ? `${id}-e` : undefined} onChange={(e) => { dirty.current = true; setText(e.target.value) }} />
        {save.isError && <p id={`${id}-e`} className="form-error small" role="alert">{(save.error as Error).message}</p>}
        <p className="adm-note">Tên miền hoặc dải địa chỉ, một mục mỗi dòng.</p>
      </div>
      <p className="apa-lock"><Icon name="lock" />Địa chỉ của aris luôn bị chặn</p>
      <div className="apa-save"><button type="button" className="adm-line" disabled={!q.data || save.isPending} onClick={() => save.mutate()}>Lưu</button></div>
    </section>
  )
}
