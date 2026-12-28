import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { OAUTH_KIND_PROVIDER, OAUTH_MESSAGE, oauthChannelName, type OAuthPopupResult } from '@aris/contracts'
import { ChannelLogo } from '../../components/ChannelLogo.tsx'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'
import { usePickBot } from './usePickBot.ts'

type Kind = 'messenger' | 'instagram' | 'zalo_oa'
const TITLE: Record<Kind, string> = { messenger: 'Nối Messenger', instagram: 'Nối Instagram', zalo_oa: 'Nối Zalo OA' }
const NOTE = {
  meta: ['Đăng nhập Facebook bằng tài khoản quản trị Page.', 'Chọn Page, và Instagram doanh nghiệp gắn với Page, để bot trả lời tin nhắn.'],
  zalo: ['Đăng nhập Zalo bằng tài khoản quản trị OA.', 'Bot trả lời tin khách nhắn tới OA.'],
} as const
const BLOCKED = 'Trình duyệt chặn cửa sổ đăng nhập. Cho phép cửa sổ bật lên rồi bấm lại.'
/** Mã ngẫu nhiên của một lượt đăng nhập (tên BroadcastChannel). */
const oauthNonce = () => { const b = new Uint8Array(18); crypto.getRandomValues(b); return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') }
type Step = { s: 'start' } | { s: 'waiting' } | { s: 'pages'; oauthId: string } | { s: 'connected'; channelId: string; name: string }

/**
 * Hộp nối Messenger / Instagram / Zalo OA (bản vẽ e2-noi-facebook, e2-chon-page, e2-noi-zalo-oa). Không có ô nhập: một nút mở cửa sổ đăng nhập,
 * cửa sổ báo kết quả bằng postMessage (chỉ nhận cùng origin). reconnectId: "Nối lại" kênh đã có (cùng Page/OA).
 */
export function ConnectOAuth({ kind, onClose, onDone, reconnectId }: { kind: Kind; onClose(): void; onDone(channelId: string): void; reconnectId?: string }) {
  const rpc = useRpc()
  const pickBot = usePickBot()
  const provider = OAUTH_KIND_PROVIDER[kind]
  const [step, setStep] = useState<Step>({ s: 'start' })
  const [err, setErr] = useState<string | null>(null)
  const [pagesPicked, setPagesPicked] = useState<string[]>([])
  const [igPicked, setIgPicked] = useState<string[]>([])
  const win = useRef<Window | null>(null)
  /** Lượt đăng nhập đang chờ: kết quả tới qua postMessage và/hoặc BroadcastChannel; chỉ xử lý lần đầu. */
  const waiting = useRef(false)
  const bc = useRef<BroadcastChannel | null>(null)
  const done = useRef(onDone); done.current = onDone
  const onResult = useRef<(e: MessageEvent) => void>(() => {})
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return
      const d = e.data as { type?: string; provider?: string; result?: OAuthPopupResult } | null
      if (d?.type !== OAUTH_MESSAGE || d.provider !== provider || !d.result) return
      if (!waiting.current) return
      waiting.current = false
      bc.current?.close(); bc.current = null
      const r = d.result
      win.current = null
      if (r.status === 'cancelled') setStep({ s: 'start' })
      else if (r.status === 'error') { setStep({ s: 'start' }); setErr(r.message) }
      else if (r.status === 'pages') { setPagesPicked([]); setIgPicked([]); setStep({ s: 'pages', oauthId: r.oauthId }) }
      else if (reconnectId) done.current(r.channelId)
      else setStep({ s: 'connected', channelId: r.channelId, name: r.name })
    }
    onResult.current = on
    window.addEventListener('message', on)
    // Người dùng tự đóng cửa sổ đăng nhập: về bước đầu (chờ chút: kết quả qua BroadcastChannel có thể tới ngay sau khi cửa sổ tự đóng).
    const t = setInterval(() => {
      if (!win.current?.closed) return
      win.current = null
      setTimeout(() => { if (waiting.current) { waiting.current = false; bc.current?.close(); bc.current = null; setStep((s) => (s.s === 'waiting' ? { s: 'start' } : s)) } }, 600)
    }, 500)
    return () => { window.removeEventListener('message', on); clearInterval(t); bc.current?.close(); bc.current = null }
  }, [provider, reconnectId])
  const oauthId = step.s === 'pages' ? step.oauthId : ''
  const pages = useQuery({ queryKey: ['oauth-pages', oauthId], queryFn: () => rpc.channels.oauthPages({ oauthId }), enabled: !!oauthId, retry: false })
  const connect = useMutation({
    mutationFn: () => rpc.channels.oauthConnect({ oauthId, pages: pagesPicked, instagram: igPicked }),
    onSuccess: (r) => {
      if (!r.failed.length && r.channelIds[0]) return onDone(r.channelIds[0])
      setErr(r.failed.map((f) => f.message).filter((m, i, a) => a.indexOf(m) === i).join(' '))
      setStep({ s: 'start' })
    },
    onError: (e) => setErr(apiErrText(e)),
  })
  const begin = async () => {
    setErr(null)
    // Mở cửa sổ ngay trong lượt bấm (trước mọi await), không thì trình duyệt mất "user activation" và chặn cửa sổ; chọn bot xong mới điều hướng.
    const w = window.open('about:blank', 'aris-oauth', 'popup,width=600,height=720')
    if (!w) { setStep({ s: 'start' }); setErr(BLOCKED); return }
    win.current = w
    waiting.current = true
    setStep({ s: 'waiting' })
    // Dự phòng khi trang đăng nhập cắt window.opener (COOP): trang kết quả báo thêm qua BroadcastChannel tên gắn với lượt này.
    const nonce = oauthNonce()
    bc.current?.close(); bc.current = null
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(oauthChannelName(nonce))
      ch.onmessage = (e) => onResult.current(e)
      bc.current = ch
    }
    let q: string
    if (reconnectId) q = `channelId=${encodeURIComponent(reconnectId)}`
    else {
      const botId = await pickBot().catch(() => undefined)
      if (!botId) {
        w.close(); win.current = null; waiting.current = false; bc.current?.close(); bc.current = null
        setStep({ s: 'start' }); setErr('Cần một bot của bạn để trả lời khách'); return
      }
      q = `botId=${encodeURIComponent(botId)}`
    }
    w.location.href = `/api/channels/oauth/${provider}/start?${q}&bc=${nonce}`
  }
  const close = () => (step.s === 'connected' ? onDone(step.channelId) : onClose())
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose: close, busy: connect.isPending })
  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id])
  const count = pagesPicked.length + igPicked.length
  return (
    <div className="ng-overlay ch-sheet" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng kn-dlg ch-connect" role="dialog" aria-modal="true" aria-labelledby="cho-h">
        <div className="ng-head"><ChannelLogo kind={kind} /><h2 id="cho-h">{TITLE[kind]}</h2><button type="button" className="icon-btn" aria-label="Đóng" disabled={connect.isPending} onClick={close}><Icon name="x" /></button></div>
        {step.s === 'pages' ? (
          <div className="kn-form">
            <div className="block co-pages">
              {pages.data?.map((p) => (
                <div key={p.pageId} className="co-page">
                  <label className={`co-pick${p.connected ? ' done' : ''}`}>
                    <input type="checkbox" checked={p.connected || pagesPicked.includes(p.pageId)} disabled={p.connected} onChange={() => toggle(pagesPicked, setPagesPicked, p.pageId)} />
                    <ChannelLogo kind="messenger" /><span className="n">{p.name}</span>{p.connected && <span className="co-done">Đã nối</span>}
                  </label>
                  {p.instagram && (
                    <label className={`co-pick co-sub${p.instagram.connected ? ' done' : ''}`}>
                      <input type="checkbox" checked={p.instagram.connected || igPicked.includes(p.instagram.id)} disabled={p.instagram.connected} onChange={() => toggle(igPicked, setIgPicked, p.instagram!.id)} />
                      <ChannelLogo kind="instagram" size={20} /><span className="n">@{p.instagram.username} · Instagram</span>{p.instagram.connected && <span className="co-done">Đã nối</span>}
                    </label>
                  )}
                </div>
              ))}
            </div>
            {(err || pages.error) && <p className="form-error" role="alert">{err ?? apiErrText(pages.error)}</p>}
            <div className="kn-end"><button type="button" className="kn-btn primary" disabled={!count || connect.isPending} onClick={() => { setErr(null); connect.mutate() }}>{connect.isPending ? 'Đang nối…' : 'Nối các kênh đã chọn'}</button></div>
          </div>
        ) : step.s === 'connected' ? (
          <div className="kn-form">
            <div className="block co-pages"><div className="co-pick done-ok"><ChannelLogo kind={kind} /><span className="n">{step.name}</span><span className="voice-status ok">Đã nối</span></div></div>
          </div>
        ) : (
          <div className="kn-form">
            <div className="kn-note ch-oauth-note"><span>{NOTE[provider][0]}</span><span>{NOTE[provider][1]}</span></div>
            {err && <p className="form-error" role="alert">{err}</p>}
            <div className="kn-end"><button type="button" className="kn-btn primary" disabled={step.s === 'waiting'} onClick={() => void begin()}>{provider === 'meta' ? 'Nối bằng Facebook' : 'Nối bằng Zalo'}</button></div>
          </div>
        )}
      </div>
    </div>
  )
}
