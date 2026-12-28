import { Component, type CSSProperties, type ReactNode, useEffect, useState } from 'react'
import type { DraftsCard as DraftsCardData, SharedChat } from '@aris/contracts'
import { Markdown } from '../chat/Markdown.tsx'
import { Icon } from '../components/Icon.tsx'
import { Mascot, mascotColor } from '../components/Mascot.tsx'
import { RpcContext, type Rpc } from '../lib/rpc.ts'
import { DraftsCard } from '../shell/DraftsCard.tsx'
import { PlotCard, type PlotCardData } from '../shell/PlotCard.tsx'
import { SearchLine, type SearchCardData } from '../shell/SearchLine.tsx'
import { ThreadAccess } from '../shell/ThreadAccess.tsx'

type View = { s: 'loading' } | { s: 'ok'; chat: SharedChat } | { s: 'gone' } | { s: 'busy' } | { s: 'error' }
type Card = SharedChat['messages'][number]['cards'][number]

/** Trang công khai không có phiên: mọi lời gọi oRPC từ thẻ con (nếu lỡ có) đều bị chặn tại chỗ, không có request nào đi ra. */
const NO_RPC = new Proxy({}, { get: () => { throw new Error('Trang chỉ đọc không gọi máy chủ') } }) as unknown as Rpc

const two = (n: number) => String(n).padStart(2, '0')
const hm = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`
const dmy = (d: Date) => `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`

function useMeta(name: string, content: string) {
  useEffect(() => {
    const el = document.createElement('meta')
    el.name = name
    el.content = content
    document.head.appendChild(el)
    return () => { el.remove() }
  }, [name, content])
}

/** Theo hệ màu của trình duyệt, không theo lựa chọn đã lưu của tài khoản; trả lại khi rời trang. */
function useBrowserScheme() {
  useEffect(() => {
    const root = document.documentElement
    const before = root.dataset.theme
    const mq = window.matchMedia?.('(prefers-color-scheme: light)')
    const apply = () => { root.dataset.theme = mq?.matches ? 'light' : 'dark' }
    apply()
    mq?.addEventListener?.('change', apply)
    return () => {
      mq?.removeEventListener?.('change', apply)
      if (before === undefined) delete root.dataset.theme
      else root.dataset.theme = before
    }
  }, [])
}

/** Một thẻ hỏng (dữ liệu lạ) không làm sập cả trang: thành dòng mờ như thẻ không chia sẻ. */
class CardBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? <p className="shr-hidden">Một thẻ không được chia sẻ</p> : this.props.children }
}

function CardView({ card, id }: { card: Card; id: string }): ReactNode {
  switch (card.kind) {
    case 'hidden': return <p className="shr-hidden">Một thẻ không được chia sẻ</p>
    case 'plot': return <PlotCard card={card as unknown as PlotCardData} />
    case 'search': return <SearchLine card={card as unknown as SearchCardData} />
    case 'drafts': return <DraftsCard card={card as unknown as DraftsCardData} messageId={id} bare />
    case 'citations': {
      const raw = (card as Record<string, unknown>).items
      const items = Array.isArray(raw) ? (raw as Array<{ title?: unknown }>).flatMap((i) => (typeof i.title === 'string' ? [i.title] : [])) : []
      return items.length ? <p className="shr-sources"><span>Nguồn:</span>{items.map((t, i) => <span key={`${i}-${t}`}>{t}</span>)}</p> : null
    }
    default: return <p className="shr-hidden">Một thẻ không được chia sẻ</p>
  }
}

/**
 * NC23a: trang chỉ đọc `/share/<key>` (spec mục 8). Không đăng nhập, không cookie: chỉ một `fetch` tới `/public/share/<key>`.
 * Chặn referrer và công cụ tìm kiếm bằng thẻ meta gắn lúc mở trang.
 */
export function SharedChatPage({ keyId }: { keyId: string }) {
  const [view, setView] = useState<View>({ s: 'loading' })
  useMeta('referrer', 'no-referrer')
  useMeta('robots', 'noindex')
  useBrowserScheme()
  useEffect(() => {
    const ac = new AbortController()
    setView({ s: 'loading' })
    fetch(`/public/share/${encodeURIComponent(keyId)}`, { credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: ac.signal })
      .then(async (r) => {
        if (r.status === 404) return setView({ s: 'gone' })
        if (r.status === 429) return setView({ s: 'busy' })
        if (!r.ok) return setView({ s: 'error' })
        setView({ s: 'ok', chat: (await r.json()) as SharedChat })
      })
      .catch((e) => { if (!ac.signal.aborted) setView({ s: 'error' }); void e })
    return () => ac.abort()
  }, [keyId])
  useEffect(() => {
    const before = document.title
    document.title = view.s === 'ok' ? `Hội thoại với ${view.chat.botName}` : 'aris'
    return () => { document.title = before }
  }, [view])

  if (view.s !== 'ok') {
    const text = view.s === 'gone' ? 'Link này không còn dùng được' : view.s === 'busy' ? 'Đang có quá nhiều lượt mở link. Thử lại sau ít phút.' : view.s === 'error' ? 'Không tải được trang này. Thử lại sau.' : ''
    return (
      <div className="shr-page"><div className="shr-block"><main className="shr-main shr-gone" aria-busy={view.s === 'loading'}>
        {view.s === 'loading' && <p>Đang tải…</p>}
        {view.s !== 'loading' && <><span className="shr-gone-icon"><Icon name="link" /></span><h1 role={view.s === 'gone' ? undefined : 'alert'}>{text}</h1></>}
        {view.s === 'gone' && <p>Link đã hết hạn, bị thu hồi hoặc người chia sẻ đã tắt.</p>}
      </main></div></div>
    )
  }
  const { chat } = view
  const taken = new Date(chat.takenAt)
  return (
    <RpcContext.Provider value={NO_RPC}><ThreadAccess.Provider value={{ readOnly: true, personName: null }}>
      <div className="shr-page" style={{ ['--bot' as string]: mascotColor(chat.mascot) } as CSSProperties}>
        <div className="shr-block">
          <header className="shr-top">
            <Mascot id={chat.mascot} size={32} />
            <div className="shr-top-t"><h1>{`Hội thoại với ${chat.botName}`}</h1><span className="shr-f">{`Bản chụp lúc ${hm(taken)} ${dmy(taken)} · chỉ đọc`}</span></div>
          </header>
          <main className="shr-main">
            <div className="lane">
              {chat.messages.map((m) => (
                <div key={m.id} className={`msg-row ${m.role === 'user' ? 'user' : 'bot'}`}>
                  {m.role === 'user' && <span className="shr-who">{`Người dùng · ${hm(new Date(m.at))}`}</span>}
                  {m.text && (m.role === 'user' ? <p className="msg user">{m.text}</p> : <div className="msg bot"><Markdown text={m.text} noDiagram /></div>)}
                  {m.files.length > 0 && <div className="msg-files">{m.files.map((f, i) => <span key={`${i}-${f}`} className="file-chip"><Icon name="file" />{f}</span>)}</div>}
                  {m.cards.map((c, i) => <CardBoundary key={`${m.id}-${i}`}><CardView card={c} id={m.id} /></CardBoundary>)}
                </div>
              ))}
            </div>
          </main>
          <footer className="shr-foot">Tạo bằng aris</footer>
        </div>
      </div>
    </ThreadAccess.Provider></RpcContext.Provider>
  )
}
