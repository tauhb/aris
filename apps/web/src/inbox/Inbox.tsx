import '../styles/inbox.css'
import '../styles/care.css'
import { CriticalBanner } from '../notifications/CriticalBanner.tsx'
import { useEffect, useState } from 'react'
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { HandoffReason, InboxFilterT } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { matches } from '../lib/fold.ts'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { channelLabels } from '../settings/channels/labels.ts'
import { ListSearch } from '../shell/ListSearch.tsx'
import { ChannelFilter } from './ChannelFilter.tsx'
import { Conversation } from './Conversation.tsx'
import { dedupeById } from './labels.ts'
import { ThreadList } from './ThreadList.tsx'
import { ThreadSide } from './ThreadSide.tsx'
import { PaletteButton } from '../shell/PaletteButton.tsx'

/**
 * Hội thoại khách trong khung chung (GĐ 7A, bản vẽ Khach). `.inbox` là display: contents; hai con là hai ô của tấm:
 * cột khách 300px (ô "Tìm khách…" + "Mọi kênh", tab, dòng khách) và vùng hội thoại (+ ngăn thông tin 320px khi mở).
 * 900–1279: ngăn mở thì cột khách thu về cột avatar 64px. 768–899: ngăn nổi có lớp tối. < 768: danh sách và hội thoại là hai màn.
 */
export function Inbox({ threadId }: { threadId: string | null }) {
  const rpc = useRpc()
  const [filter, setFilter] = useState<InboxFilterT | null>(null)
  const [channelId, setChannelId] = useState('')
  // NC4: chip lọc lý do ở tab Cần người; '' là mọi lý do.
  const [reason, setReason] = useState<HandoffReason | ''>('')
  const [reasons, setReasons] = useState<Array<[HandoffReason, string]>>([])
  const [drawer, setDrawer] = useState(false)
  const [query, setQuery] = useState('')
  const float = useMedia(MQ.float), phone = useMedia(MQ.phone)
  // biome-ignore lint/correctness/useExhaustiveDependencies: đổi hội thoại thì đóng ngăn
  useEffect(() => setDrawer(false), [threadId])
  const shown = filter ?? 'all'
  const reasonOn = shown === 'needs' && reason ? reason : ''
  const list = useInfiniteQuery({
    queryKey: ['inbox', shown, channelId, reasonOn],
    initialPageParam: undefined as Date | undefined,
    queryFn: ({ pageParam }) => rpc.channels.inbox({ filter: shown, ...(reasonOn ? { reason: reasonOn } : {}), ...(channelId ? { channelId } : {}), ...(pageParam ? { before: pageParam } : {}) }),
    getNextPageParam: (p) => p.next ?? undefined,
    refetchInterval: 10_000,
    placeholderData: keepPreviousData,
  })
  const first = list.data?.pages[0]
  useEffect(() => { if (filter === null && first) setFilter(first.counts.needs > 0 ? 'needs' : 'all') }, [filter, first])
  // Các lý do đang có: lấy từ danh sách chưa lọc, giữ nguyên khi đang lọc (kẻo chip biến mất ngay khi chọn).
  const firstItems = first?.items
  useEffect(() => {
    if (!firstItems || reasonOn || shown !== 'needs') return
    const seen = new Map<HandoffReason, string>()
    for (const t of firstItems) if (t.reason && t.reasonLabel) seen.set(t.reason, t.reasonLabel)
    setReasons([...seen])
  }, [firstItems, reasonOn, shown])
  const onFilter = (f: InboxFilterT) => { setFilter(f); setReason('') }
  const summary = useQuery({ queryKey: ['inbox-summary'], queryFn: () => rpc.channels.summary(), refetchInterval: 15_000 })
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => rpc.channels.list() })
  const allChannels = [...(channels.data?.mine ?? []), ...(channels.data?.staffed ?? [])]
  const data = first && { items: dedupeById(list.data!.pages.flatMap((p) => p.items)).filter((t) => matches(t.title, query)), counts: first.counts }
  if (summary.data?.off) {
    return (
      <div className="inbox">
        <section className="ib-off" aria-label="Hội thoại khách">
          <div className="care-off">
            <span className="care-off-ico" aria-hidden="true"><Icon name="inbox" /></span>
            <h1>Chăm sóc khách đang tắt</h1>
            <p>Quản trị công ty bật lại ở Quản trị → Module. Các kênh và hội thoại vẫn được giữ.</p>
          </div>
        </section>
      </div>
    )
  }
  return (
    <div className={`inbox${threadId ? ' has-thread' : ''}${threadId && drawer ? ' side-open' : ''}`}>
      <section className="list-col ib-list" aria-label="Danh sách hội thoại">
        {/* Một h1 mỗi màn (dọn sót 7A): mở hội thoại thì h1 là tên khách (Conversation), tiêu đề cột thành h2. */}
        {phone
          ? <div className="list-bar">{threadId ? <h2 className="list-title">Hội thoại khách</h2> : <h1 className="list-title">Hội thoại khách</h1>}<PaletteButton /></div>
          : threadId ? <h2 className="visually-hidden">Hội thoại khách</h2> : <h1 className="visually-hidden">Hội thoại khách</h1>}
        <div className="col-head">
          <ListSearch label="Tìm khách…" value={query} onChange={setQuery} hotkey />
          {allChannels.length > 1 && <ChannelFilter channels={allChannels} value={channelId} onChange={setChannelId} />}
        </div>
        <ThreadList channelNames={allChannels.length > 1 ? channelLabels(allChannels) : null} filter={shown} onFilter={onFilter} reason={reasonOn} reasons={reasons} onReason={(r) => setReason(r)} data={data} loading={list.isPending} activeId={threadId}
          onOpen={(id) => navigate(`/app/inbox/${id}`)} query={query} onClearQuery={() => setQuery('')}
          more={list.hasNextPage ? { busy: list.isFetchingNextPage, load: () => void list.fetchNextPage() } : null} />
      </section>
      {threadId ? (
        <div className="ib-main">
          <CriticalBanner />
          <Conversation threadId={threadId} sideOpen={drawer} onBack={() => navigate('/app/inbox')} onToggleSide={() => setDrawer((v) => !v)} onOpenSide={() => setDrawer(true)} />
          <ThreadSide threadId={threadId} drawer={drawer} onCloseDrawer={() => setDrawer(false)} />
          {float && drawer && <button type="button" className="panel-scrim" aria-label="Đóng ngăn" tabIndex={-1} onClick={() => setDrawer(false)} />}
        </div>
      ) : <div className="ib-main ib-empty"><CriticalBanner /></div>}
    </div>
  )
}
