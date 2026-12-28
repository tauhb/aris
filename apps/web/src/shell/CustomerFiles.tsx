import '../styles/inbox.css'
import { useRef } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { PanelSec } from './PanelSec.tsx'

/** Loại tệp khách nhận được (API trả 415 với loại khác): chọn tệp chỉ gợi ý các đuôi này. */
const ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.gif,.docx,.xlsx,.pptx,.txt,.csv,.mp3,.m4a,.ogg'

async function failText(r: Response, fallback: string): Promise<string> {
  return ((await r.json().catch(() => ({}))) as { message?: string }).message ?? fallback
}

/**
 * Thư mục "Cho khách" (GĐ 6D): chỉ tệp ở đây bot đọc và gửi được ở lượt trả lời khách. Chỉ chủ bot hoặc quản trị thêm, xoá.
 * Theo khuôn khối "Tệp của bot" kế bên: `.p-row plain`, nút chữ `.p-all`.
 */
export function CustomerFiles({ bot, canEdit }: { bot: { id: string }; canEdit: boolean }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['bot-files', bot.id, 'guest-docs'], queryFn: () => rpc.files.list({ botId: bot.id, folder: 'guest-docs', limit: 100 }) })
  const input = useRef<HTMLInputElement>(null)
  const upload = useMutation({
    mutationFn: async (f: File) => {
      const fd = new FormData(); fd.set('file', f); fd.set('botId', bot.id); fd.set('folder', 'guest-docs')
      const r = await fetch('/api/files', { method: 'POST', body: fd, credentials: 'include' })
      if (!r.ok) throw new Error(await failText(r, 'Không tải lên được'))
    },
    onSuccess: () => { remove.reset(); void q.refetch() },
  })
  // Tệp đang nằm trong tin chờ gửi thì API từ chối (409): hiện câu lỗi đó.
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const r = await fetch(`/api/files/${id}`, { method: 'DELETE', credentials: 'include' })
      if (!r.ok) throw new Error(await failText(r, 'Không xoá được'))
    },
    onSuccess: () => { upload.reset(); void q.refetch() },
  })
  const items = q.data?.items ?? []
  const err = upload.error ?? remove.error
  return (
    <PanelSec title="Cho khách" meta={q.data ? q.data.total : undefined}>
      <p className="psec-note">Khách đọc được các tệp này</p>
      {items.map((f) => (
        <div key={f.id} className="p-row plain cf-row"><span className="t">{f.name}</span>
          {canEdit && <button type="button" className="icon-btn" aria-label={`Xoá ${f.name}`} disabled={remove.isPending} onClick={() => remove.mutate(f.id)}><Icon name="trash" /></button>}
        </div>
      ))}
      {canEdit && <>
        <button type="button" className="p-all" onClick={() => input.current?.click()} disabled={upload.isPending}>Thêm tệp</button>
        <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = '' }} />
      </>}
      {err && <p className="form-error small" role="alert">{(err as Error).message}</p>}
    </PanelSec>
  )
}
