import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'

const KIND_LABEL: Record<string, string> = { telegram: 'Telegram', zalo_bot: 'Zalo Bot', zalo_personal: 'Zalo cá nhân', lark: 'Lark', slack: 'Slack' }
const KEY = ['notifications', 'chat-links']

function mmss(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

/** Mã nối đang chờ: đếm ngược theo expiresAt của máy chủ, hết giờ thì báo cho cha ẩn mã. */
function CodeBox({ code, expiresAt, target, onExpire }: { code: string; expiresAt: string; target: string; onExpire(): void }) {
  const end = new Date(expiresAt).getTime()
  const [left, setLeft] = useState(() => end - Date.now())
  useEffect(() => {
    const t = setInterval(() => {
      const l = end - Date.now()
      setLeft(l)
      if (l <= 0) onExpire()
    }, 1000)
    return () => clearInterval(t)
  }, [end, onExpire])
  return (
    <div className="cl-code">
      <div className="cl-code-num" style={{ fontSize: 28, letterSpacing: 4, fontWeight: 600 }}>{code}</div>
      <div className="nt-hint">Nhắn mã này cho bot {target} trong 10 phút.</div>
      <div className="nt-hint" aria-live="off">{mmss(left)}</div>
    </div>
  )
}

/** NC21b: nối tài khoản chat của chính người dùng để nhận bản tin/mục gấp và chat với bot. */
export function ChatLinks() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [codes, setCodes] = useState<Record<string, { code: string; expiresAt: string }>>({})
  const waiting = Object.keys(codes).length > 0
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => rpc.notifications.chatLinks.list(),
    refetchInterval: waiting ? 5000 : false,
  })
  const refresh = () => void qc.invalidateQueries({ queryKey: KEY })
  const issue = useMutation({
    mutationFn: (channelId: string) => rpc.notifications.chatLinks.issue({ channelId }),
    onSuccess: (r, channelId) => setCodes((c) => ({ ...c, [channelId]: r })),
  })
  const unlink = useMutation({
    mutationFn: (channelId: string) => rpc.notifications.chatLinks.unlink({ channelId }),
    onSuccess: refresh,
  })
  const expire = (channelId: string) => {
    setCodes((c) => { const { [channelId]: _gone, ...rest } = c; return rest })
    refresh()
  }
  const links = q.data?.links ?? []
  // Nối xong (linked) thì bỏ mã còn treo để dừng hỏi lại.
  useEffect(() => {
    const done = links.filter((l) => l.linked && codes[l.channelId])
    if (done.length) setCodes((c) => { const n = { ...c }; for (const l of done) delete n[l.channelId]; return n })
  }, [links, codes])
  return (
    <div className="nt-today cl-block">
      <div className="nt-type">Kênh chat của bạn</div>
      <div className="nt-hint">Nhận bản tin và mục gấp qua Telegram, Zalo hoặc Lark, và chat với bot ngay trên đó.</div>
      {q.data && links.length === 0 && <p className="nt-hint">Công ty chưa bật kênh chat nào cho nhân viên.</p>}
      {links.map((l) => {
        const c = codes[l.channelId]
        return (
          <div key={l.channelId} className="cl-row" style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '8px 0' }}>
            <div style={{ minWidth: 160 }}><b>{l.channelName}</b><div className="nt-hint">{KIND_LABEL[l.kind] ?? l.kind}</div></div>
            <div>
              {l.linked ? (
                <span><span className="nt-hint">Đã nối</span>{' '}
                  <button type="button" className="btn-secondary" disabled={unlink.isPending} onClick={() => { if (window.confirm('Gỡ nối kênh này?')) unlink.mutate(l.channelId) }}>Gỡ</button></span>
              ) : l.byCode ? (
                c ? <CodeBox code={c.code} expiresAt={c.expiresAt} target={l.botHandle ?? l.channelName} onExpire={() => expire(l.channelId)} />
                  : <button type="button" className="btn-secondary" disabled={issue.isPending} onClick={() => issue.mutate(l.channelId)}>Lấy mã</button>
              ) : (
                <span className="nt-hint">Nhắn bot một lần, Aris nhận ra bạn qua email công ty.</span>
              )}
            </div>
          </div>
        )
      })}
      {(issue.isError || unlink.isError) && <p className="form-error small" role="alert">{((issue.error ?? unlink.error) as Error).message}</p>}
    </div>
  )
}
