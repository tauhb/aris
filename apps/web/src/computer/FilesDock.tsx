import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'

const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`)

/** Ngăn Tệp: duyệt thư mục trong máy, tải tệp về (dưới 25 MB). */
export function FilesDock({ botId }: { botId: string }) {
  const rpc = useRpc()
  const [path, setPath] = useState('.')
  const list = useQuery({ queryKey: ['computer-files', botId, path], queryFn: () => rpc.computer.files({ botId, path }) })
  const dl = useMutation({
    mutationFn: (p: string) => rpc.computer.download({ botId, path: p }),
    onSuccess: (r, p) => { const a = document.createElement('a'); a.href = `/api/files/${r.fileId}`; a.download = p.split('/').at(-1) ?? 'tep'; a.click() },
  })
  const up = path === '.' ? null : path.split('/').slice(0, -1).join('/') || '.'
  return (
    <div className="pc-files-dock">
      <p className="pc-path">{path === '.' ? 'Thư mục nhà' : path}</p>
      <ul>
        {up && <li><button type="button" className="text-act" onClick={() => setPath(up)}>.. (lên trên)</button></li>}
        {(list.data?.entries ?? []).filter((e) => !e.path.split('/').at(-1)!.startsWith('.')).map((e) => (
          <li key={e.path}>
            {e.type === 'dir'
              ? <button type="button" className="text-act" onClick={() => setPath(e.path)}>{e.path.split('/').at(-1)}/</button>
              : <button type="button" className="text-act" onClick={() => dl.mutate(e.path)}>{e.path.split('/').at(-1)}</button>}
            <span>{e.type === 'dir' ? '' : fmtSize(e.size)}</span>
          </li>
        ))}
      </ul>
      {list.error && <p className="form-error" role="alert">{(list.error as Error).message}</p>}
      {dl.error && <p className="form-error" role="alert">{(dl.error as Error).message}</p>}
    </div>
  )
}
