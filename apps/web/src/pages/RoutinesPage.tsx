import { useEffect, useRef, useState } from 'react'
import { useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { matches } from '../lib/fold.ts'
import { useIntent } from '../lib/intent.ts'
import { navigate, replaceRoute, routinePath } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { usePopover } from '../lib/usePopover.ts'
import { fmtLong, fmtRun, hhmm, lastLine, NOTIFY_LABEL, type RoutineItem, routineSub, runResult, runsHead, SOURCE_LABEL, tzLabel } from '../routines/format.ts'
import { RoutineEditor, useRoutineModelLabel } from '../routines/RoutineEditor.tsx'
import { ColGroup, ColHead, ColNone, ColRow, PageFrame, PageTop } from './PageFrame.tsx'

type Bot = { id: string; name: string; mascot: string }
const botOf = (r: RoutineItem): Bot => ({ id: r.botId, name: r.botName, mascot: r.botMascot })
const PAGE = 20
const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')
const EMPTY = 'Chưa có lịch việc nào. Nhờ bot làm việc lặp lại, ví dụ mỗi sáng tóm tắt tin.'

/** Nút "Lịch việc mới": một bot quản lý được thì mở thẳng hộp tạo có sẵn; nhiều bot thì menu chọn bot (bàn phím như menu "+" cột Bot); không có bot nào thì không có nút. */
function NewRoutine({ bots, onPick, big = false, openNow = 0, onOpened }: { bots: Bot[]; onPick(b: Bot): void; big?: boolean; openNow?: number; onOpened?(): void }) {
  const pop = usePopover()
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => { if (pop.open) menu.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus() }, [pop.open])
  // Ý định từ ⌘K: nhiều bot thì mở menu chọn bot (một bot đã được trang mở thẳng hộp tạo).
  // biome-ignore lint/correctness/useExhaustiveDependencies: chỉ chạy khi có ý định mới (openNow tăng), không theo số bot hay hàm của popover
  useEffect(() => { if (openNow && bots.length > 1) { pop.setOpen(true); onOpened?.() } }, [openNow])
  if (!bots.length) return null
  const many = bots.length > 1
  const click = () => (many ? pop.setOpen(!pop.open) : onPick(bots[0]!))
  const pick = (b: Bot) => { pop.setOpen(false); btn.current?.focus(); onPick(b) }
  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
    const i = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus() }
    else if (e.key === 'Home') { e.preventDefault(); items[0]?.focus() }
    else if (e.key === 'End') { e.preventDefault(); items.at(-1)?.focus() }
    else if (e.key === 'Escape') { e.preventDefault(); pop.setOpen(false); btn.current?.focus() }
  }
  return (
    <div className="plus-menu rtp-new" ref={pop.ref}>
      {big
        ? <button type="button" ref={btn} className="btn-primary" aria-haspopup={many ? 'menu' : undefined} aria-expanded={many ? pop.open : undefined} onClick={click}><Icon name="plus" />Lịch việc mới</button>
        : <button type="button" ref={btn} className="icon-btn" aria-label="Lịch việc mới" aria-haspopup={many ? 'menu' : undefined} aria-expanded={many ? pop.open : undefined} onClick={click}><Icon name="plus" /></button>}
      {pop.open && (
        <div className="menu" role="menu" aria-label="Lịch việc mới" ref={menu} onKeyDown={keys}>
          {bots.map((b) => <button key={b.id} type="button" role="menuitem" onClick={() => pick(b)}><Mascot id={b.mascot} size={18} /><span>{b.name}</span></button>)}
        </div>
      )}
    </div>
  )
}

/**
 * Trang Lịch việc (GĐ 7 P1; bản vẽ Main, DtLichViec, DtLichViecChiTiet): lịch việc của mọi space người xem (routines.list theo từng space),
 * cột Đang bật / Đã tắt, nội dung một lịch việc. Quyền sửa theo canEdit của từng lịch việc như ở ngăn bot.
 */
export function RoutinesPage({ id }: { id: string | null }) {
  const rpc = useRpc()
  const phone = useMedia(MQ.phone)
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const lists = useQueries({ queries: (spaces.data ?? []).map((s) => ({ queryKey: ['routines', { spaceId: s.id }], queryFn: () => rpc.routines.list({ spaceId: s.id }), refetchInterval: 30_000 })) })
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}) })
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState<Bot | null>(null)
  // NC23a: nháp từ menu Thêm trên tin (tên, chỉ dẫn) cho trình sửa routine mới.
  const [seed, setSeed] = useState<{ name: string; instruction: string } | null>(null)
  // Một space lỗi không làm kẹt trang: dùng các space tải được; chỉ khi mọi space lỗi (hay không đọc được space) mới hiện câu lỗi.
  const failed = lists.length > 0 && lists.every((l) => l.isError)
  const loadErr = spaces.isError ? spaces.error : failed ? lists[0]!.error : null
  const loaded = !!spaces.data && !failed && lists.every((l) => !l.isPending)
  const all = lists.flatMap((l) => l.data?.items ?? [])
  const ordered = [...all.filter((r) => r.enabled), ...all.filter((r) => !r.enabled)]
  const cur = ordered.find((r) => r.id === id) ?? null
  const firstId = ordered[0]?.id
  useEffect(() => {
    if (!loaded) return
    // id sai hay không còn quyền: về trang không id, không nói gì thêm. Máy tính chưa chọn thì mở mục đầu; điện thoại giữ màn danh sách.
    if (id && !cur) replaceRoute(routinePath())
    else if (!id && !phone && firstId) replaceRoute(routinePath(firstId))
  }, [loaded, id, cur, phone, firstId])
  const manageable = (bots.data ?? []).filter((b) => b.canManage).map((b) => ({ id: b.id, name: b.name, mascot: b.mascot }))
  const [openNow, setOpenNow] = useState(0)
  useIntent('new-routine', (i) => {
    const from = i.draft && manageable.find((b) => b.id === i.draft!.botId)
    if (i.draft && from) { setSeed({ name: i.draft.name, instruction: i.draft.instruction }); setCreating(from) }
    else if (manageable.length === 1) setCreating(manageable[0]!)
    else setOpenNow((n) => n + 1)
  }, loaded && !!bots.data)
  const shown = ordered.filter((r) => matches(r.name, q))
  const row = (r: RoutineItem) => {
    const last = lastLine(r)
    return (
      <ColRow key={r.id} href={routinePath(r.id)} current={r.id === id} lead={<Mascot id={r.botMascot} size={phone ? 32 : 24} />} name={r.name} sub={routineSub(r)}
        end={last.dot === 'fail' ? <span className="rt-dot fail"><span className="visually-hidden">{last.text}</span></span> : undefined} />
    )
  }
  const on = shown.filter((r) => r.enabled), off = shown.filter((r) => !r.enabled)
  const empty = loadErr ? <p className="form-error" role="alert">{errText(loadErr)}</p>
    : loaded && !all.length && <div className="pg-empty"><p>{EMPTY}</p><NewRoutine bots={manageable} onPick={setCreating} openNow={openNow} onOpened={() => setOpenNow(0)} big /></div>
  return (<>
    <PageFrame label="Danh sách lịch việc" title="Lịch việc" list={!id} col={<>
      <ColHead label="Tìm lịch việc…" value={q} onChange={setQ}><NewRoutine bots={manageable} onPick={setCreating} openNow={empty ? 0 : openNow} onOpened={() => setOpenNow(0)} /></ColHead>
      {on.length > 0 && <ColGroup title="Đang bật">{on.map(row)}</ColGroup>}
      {off.length > 0 && <ColGroup title="Đã tắt">{off.map(row)}</ColGroup>}
      {!!q && !shown.length && <ColNone onClear={() => setQ('')} />}
      {phone && empty}
    </>}>
      {cur
        ? <RoutineView key={cur.id} r={cur} spaceName={spaces.data?.find((s) => s.id === cur.spaceId)?.name ?? ''} />
        : empty && <><PageTop title="Lịch việc" /><div className="pg-body">{empty}</div></>}
    </PageFrame>
    {/* Ngoài PageFrame: màn danh sách điện thoại không vẽ phần nội dung. */}
    {creating && <RoutineEditor routineId={null} bot={creating} draft={seed ?? undefined} onClose={() => { setCreating(null); setSeed(null) }} />}
  </>)
}

/** Nội dung một lịch việc: thanh trên (công tắc, Chạy thử, Sửa khi có quyền), sẽ làm gì, lịch sử chạy (Xem thêm theo con trỏ), cột phải. */
function RoutineView({ r, spaceName }: { r: RoutineItem; spaceName: string }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const bot = botOf(r)
  const detail = useQuery({ queryKey: ['routine', r.id], queryFn: () => rpc.routines.get({ id: r.id }) })
  const preview = useQuery({ queryKey: ['routine-preview-page', r.id, JSON.stringify(r.trigger), r.timezone], queryFn: () => rpc.routines.preview({ trigger: r.trigger, timezone: r.timezone }), retry: false })
  const runs = useInfiniteQuery({
    queryKey: ['routine-runs-page', r.id],
    initialPageParam: undefined as Date | undefined,
    queryFn: ({ pageParam }) => rpc.routines.runs({ id: r.id, limit: PAGE, ...(pageParam ? { before: pageParam } : {}) }),
    getNextPageParam: (p, pages) => (p.items.length && pages.reduce((n, x) => n + x.items.length, 0) < p.total ? new Date(p.items.at(-1)!.scheduledFor) : undefined),
  })
  const model = useRoutineModelLabel(bot)
  const [editing, setEditing] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['routines'] })
  const fail = (e: unknown) => setNote({ ok: false, text: (e as Error).message })
  const toggle = useMutation({ mutationFn: (enabled: boolean) => rpc.routines.setEnabled({ id: r.id, enabled }), onSettled: refresh, onError: fail })
  const run = useMutation({
    mutationFn: () => rpc.routines.runNow({ id: r.id }),
    onSuccess: () => { setNote({ ok: true, text: `Đã gửi cho ${bot.name}. Kết quả sẽ hiện trong chat.` }); void refresh(); void qc.invalidateQueries({ queryKey: ['routine-runs-page', r.id] }) },
    onError: fail,
  })
  const rows = runs.data?.pages.flatMap((p) => p.items) ?? []
  const open = (e: React.MouseEvent, href: string) => { e.preventDefault(); navigate(href); window.dispatchEvent(new HashChangeEvent('hashchange')) }
  return (<>
    <PageTop title={r.name} lead={<Mascot id={r.botMascot} size={24} />} sub={`${r.botName} · ${spaceName}`} back={routinePath()}>
      {r.canEdit && (<>
        <label className="rtp-on"><span>{r.enabled ? 'Đang bật' : 'Đã tắt'}</span>
          <input type="checkbox" role="switch" className="switch" checked={r.enabled} aria-checked={r.enabled} aria-label={`Bật ${r.name}`} disabled={toggle.isPending} onChange={(e) => toggle.mutate(e.target.checked)} /></label>
        <button type="button" className="ghost" disabled={run.isPending} onClick={() => run.mutate()}><Icon name="play" />Chạy thử</button>
        <button type="button" className="ghost" onClick={() => setEditing(true)}><Icon name="edit" />Sửa</button>
      </>)}
    </PageTop>
    <div className="pg-body rtp">
      <div className="rtp-main">
        {note && <p className={note.ok ? 'rt-notice' : 'form-error'} role={note.ok ? 'status' : 'alert'}>{note.text}</p>}
        <section className="block" aria-labelledby="rtp-do"><h3 id="rtp-do">{`${r.botName} sẽ làm gì`}</h3><p className="rtp-text">{detail.data?.instruction ?? ''}</p></section>
        <section className="block rtp-hist" aria-labelledby="rtp-h">
          <h3 id="rtp-h">Lịch sử chạy</h3>
          <div className="rt-hrow rt-hhead"><span>Hẹn</span><span>Chạy</span><span>Nguồn</span><span>Kết quả</span><span className="visually-hidden">Xem</span></div>
          {runs.isError && <p className="form-error" role="alert">{(runs.error as Error).message}</p>}
          {runs.isSuccess && !rows.length && <p className="rt-empty">Chưa có lượt chạy nào.</p>}
          {rows.map((x) => {
            const res = runResult(x)
            const href = `/app/${r.botId}#msg-${x.messageId}`
            return (
              <div className="rt-hrow num" key={x.id}>
                <span>{fmtRun(new Date(x.scheduledFor), r.timezone)}</span>
                <span>{x.startedAt ? hhmm(new Date(x.startedAt), r.timezone) : '—'}</span>
                <span>{SOURCE_LABEL[x.trigger]}</span>
                <span className="rt-st"><span className={`rt-dot ${res.dot}`} />{res.text}</span>
                {x.messageId ? <a href={href} onClick={(e) => open(e, href)}>Xem</a> : <span />}
              </div>
            )
          })}
          {runs.hasNextPage && <button type="button" className="ghost" disabled={runs.isFetchingNextPage} onClick={() => void runs.fetchNextPage()}>Xem thêm</button>}
        </section>
      </div>
      <aside className="rtp-side">
        <section className="block" aria-labelledby="rtp-l">
          <h3 id="rtp-l" className="rtp-k">Lịch</h3>
          <p className="rtp-desc">{r.describe}</p>
          <p className="rtp-k">{tzLabel(r.timezone)}</p>
          {!!preview.data?.runs.length && (<>
            <h4 className="rtp-k">{runsHead(r.trigger.kind)}</h4>
            <ol className="rt-next num">{preview.data.runs.map((d, i) => <li key={new Date(d).getTime()}><span>{i + 1}</span><span>{fmtLong(new Date(d), preview.data.timezone)}</span></li>)}</ol>
          </>)}
        </section>
        <dl className="block rtp-facts">
          <div><dt>Báo kết quả</dt><dd>{NOTIFY_LABEL[r.notify]}</dd></div>
          <div><dt>Model</dt><dd>{model}</dd></div>
          {r.createdByName && <div><dt>Tạo</dt><dd>{`Do ${r.createdByName} đặt`}</dd></div>}
        </dl>
      </aside>
    </div>
    {editing && <RoutineEditor routineId={r.id} bot={bot} onClose={() => setEditing(false)} />}
  </>)
}
