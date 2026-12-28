import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Message } from '@aris/contracts'
import { createContext, type ReactNode, useContext, useEffect, useRef } from 'react'
import { Icon } from '../components/Icon.tsx'
import { type Rpc, useRpc } from '../lib/rpc.ts'

type FileState = Awaited<ReturnType<Rpc['files']['states']>>[number]
const States = createContext<Map<string, FileState>>(new Map())

/** Hỏi một lần trạng thái mọi tệp của khung chat; FileItem bên trong đọc theo id. Không bọc thì thẻ hiện như thường. */
export function FileStates({ messages, children }: { messages: Message[]; children: ReactNode }) {
  const rpc = useRpc()
  const ids = [...new Set(messages.flatMap((m) => m.blocks.flatMap((b) => (b.type === 'file' ? [(b as unknown as { fileId: string }).fileId] : []))))]
  const q = useQuery({
    queryKey: ['file-states', ids],
    // Máy chủ nhận tối đa 200 id một lần.
    queryFn: async () => (await Promise.all(Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => rpc.files.states({ ids: ids.slice(i * 200, (i + 1) * 200) })))).flat(),
    enabled: ids.length > 0,
    placeholderData: keepPreviousData,
  })
  return <States.Provider value={new Map(q.data?.map((s) => [s.id, s]))}>{children}</States.Provider>
}

/** Chuyển tệp vào thùng rác, hoặc khôi phục. */
export function useFileTrash() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, restore }: { id: string; restore?: boolean }) => {
      const r = await fetch(`/api/files/${id}${restore ? '/restore' : ''}`, { method: restore ? 'POST' : 'DELETE', credentials: 'include' })
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { message?: string }).message ?? (restore ? 'Không khôi phục được' : 'Không xoá được'))
    },
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['file-states'] }), qc.invalidateQueries({ queryKey: ['bot-files'] })]),
  })
}

const Gone = ({ children }: { children: ReactNode }) => <span className="file-chip file-gone"><Icon name="file" />{children}</span>

/** Một thẻ tệp trong chat: kèm nút thùng rác khi được xoá; đã xoá thì thay bằng dòng "Tệp đã xoá · Khôi phục". */
export function FileItem({ fileId, name, children }: { fileId: string; name: string; children: ReactNode }) {
  const s = useContext(States).get(fileId)
  if (s?.state === 'gone') return <Gone>Tệp không còn</Gone>
  if (s?.state === 'trashed' || s?.canDelete) return <Trashable name={name} s={s}>{children}</Trashable>
  return children
}

function Trashable({ name, s, children }: { name: string; s: FileState; children: ReactNode }) {
  const act = useFileTrash()
  // Nút vừa bấm bị thay bằng nút khác: đưa tiêu điểm sang nút đó, không để rơi về đầu trang.
  const root = useRef<HTMLSpanElement>(null), want = useRef<FileState['state'] | null>(null)
  useEffect(() => {
    // Đợi trạng thái mới vẽ xong (hoặc lỗi) rồi mới đặt, kẻo đặt vào nút sắp bị thay.
    if (!want.current || act.isPending || (!act.error && s.state !== want.current)) return
    want.current = null
    root.current?.querySelector<HTMLElement>('.file-restore, .file-del')?.focus()
  }, [act.isPending, act.error, s.state])
  const run = (restore: boolean) => { want.current = restore ? 'ok' : 'trashed'; act.mutate({ id: s.id, restore }) }
  return (
    <span className="file-item" ref={root}>
      {s.state === 'trashed'
        ? <Gone>Tệp đã xoá{s.canRestore && <> · <button type="button" className="file-restore" aria-label={`Khôi phục ${name}`} disabled={act.isPending} onClick={() => run(true)}>Khôi phục</button></>}</Gone>
        : <>{children}<button type="button" className="icon-btn file-del" aria-label={`Xoá ${name}`} disabled={act.isPending} onClick={() => run(false)}><Icon name="trash" /></button></>}
      {act.error && <span className="form-error small" role="alert">{act.error.message}</span>}
    </span>
  )
}
