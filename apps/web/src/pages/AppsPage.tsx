import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AppPage } from '@aris/contracts/apps'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { AppThumb } from '../apps/AppThumb.tsx'
import { ago } from '../apps/format.ts'
import { fmtDay } from '../lib/time.ts'
import { appPath, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { safeSet } from '../lib/storage.ts'
import { PageTop } from './PageFrame.tsx'

type Tab = 'all' | 'public' | 'private' | 'expired'
const TABS: Array<[Tab, string]> = [['all', 'Tất cả'], ['public', 'Công khai'], ['private', 'Riêng'], ['expired', 'Hết hạn']]
const HINT = 'Làm trang báo cáo doanh số tuần này có biểu đồ, rồi mở link cho sếp xem.'
const EMPTY = `Nhờ bot làm một trang, ví dụ: "${HINT}"`
const num = new Intl.NumberFormat('vi-VN')

export const kindOf = (p: AppPage): Exclude<Tab, 'all'> => (!p.public ? 'private' : p.expired ? 'expired' : 'public')

/** Pill chia sẻ của một trang: Riêng, Hết hạn dd/mm, Công khai kèm mật khẩu hay số website nhúng. */
export function sharePill(p: AppPage): { text: string; tone: 'pos' | 'warn' | 'off' } {
  if (!p.public) return { text: 'Riêng', tone: 'off' }
  if (p.expired) return { text: `Hết hạn ${p.expiresAt ? fmtDay(new Date(p.expiresAt)) : ''}`.trim(), tone: 'warn' }
  if (p.hasPassword) return { text: 'Công khai · mật khẩu', tone: 'pos' }
  if (p.embedOrigins.length) return { text: `Công khai · nhúng ${p.embedOrigins.length} website`, tone: 'pos' }
  return { text: 'Công khai', tone: 'pos' }
}

/**
 * Trang App của space (NC8b; bản vẽ "Trang App của space"): bảng các trang bot làm, lọc theo tình trạng chia sẻ và bot.
 * Lượt xem chỉ có ở link công khai; trang riêng ghi "—".
 */
export function AppsPage() {
  const rpc = useRpc()
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}) })
  const [picked, setPicked] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('all')
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  useEffect(() => { const t = setTimeout(() => setDq(q), 250); return () => clearTimeout(t) }, [q])
  const [botId, setBotId] = useState('')
  const ids = (spaces.data ?? []).map((s) => s.id)
  const spaceId = picked && ids.includes(picked) ? picked : ids[0]
  const space = spaces.data?.find((s) => s.id === spaceId)
  const spaceBots = (bots.data ?? []).filter((b) => b.spaceId === spaceId)
  const list = useQuery({
    queryKey: ['apps', { spaceId, botId, q: dq }], enabled: !!spaceId, refetchInterval: 30_000,
    queryFn: () => rpc.apps.list({ spaceId: spaceId!, botId: botId || undefined, q: dq.trim() || undefined, filter: 'all' }),
  })
  const items = list.data?.items ?? []
  const counts = useMemo(() => ({ all: items.length, public: items.filter((p) => kindOf(p) === 'public').length, private: items.filter((p) => kindOf(p) === 'private').length, expired: items.filter((p) => kindOf(p) === 'expired').length }), [items])
  const shown = tab === 'all' ? items : items.filter((p) => kindOf(p) === tab)
  // Lượt xem chỉ tính từ link công khai.
  const total = shown.filter((p) => p.public).reduce((s, p) => s + p.viewCount, 0)
  const max = Math.max(1, ...shown.map((p) => p.viewCount))
  const askBot = spaceBots.find((b) => b.id === botId) ?? spaceBots.find((b) => b.canManage)
  // Mở chat với bot và điền sẵn câu gợi ý vào ô nhắn (nháp của bot đó); người dùng đọc, sửa rồi mới gửi.
  const ask = () => { if (!askBot) return; safeSet(`aris.draft.${askBot.id}`, HINT); navigate(`/app/${askBot.id}`) }
  const loaded = list.isSuccess
  return (
    <div className="pg app-pg">
      <div className="pg-main">
        <PageTop title="Trang App" sub={space ? `Trang bot làm cho ${space.name}` : undefined}>
          {askBot && <button type="button" className="btn-primary" onClick={ask}><Icon name="plus" />Nhờ bot làm trang</button>}
        </PageTop>
        <div className="pg-body app-body">
          <div className="app-bar">
            <div className="app-tabs" role="tablist" aria-label="Lọc trang">
              {TABS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{label} <span className="num">{counts[k]}</span></button>)}
            </div>
            <input className="app-q" type="search" aria-label="Tìm trang" placeholder="Tìm trang" value={q} onChange={(e) => setQ(e.target.value)} />
            {(spaces.data?.length ?? 0) > 1 && <select className="app-sel" aria-label="Space" value={spaceId ?? ''} onChange={(e) => { setPicked(e.target.value); setBotId('') }}>{spaces.data!.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>}
            <select className="app-sel" aria-label="Lọc theo bot" value={botId} onChange={(e) => setBotId(e.target.value)}>
              <option value="">Mọi bot</option>
              {spaceBots.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
          {list.isError && <p className="form-error" role="alert">{list.error instanceof Error && list.error.message ? list.error.message : 'Không tải được danh sách trang. Thử lại sau.'}</p>}
          {(spaces.isPending || (!!spaceId && list.isPending)) && <p className="muted">Đang tải…</p>}
          {loaded && items.length === 0 && !dq && !botId ? <p className="pg-empty app-empty">{EMPTY}</p>
            : loaded && shown.length === 0 ? <p className="pg-empty app-empty">Không có trang nào khớp.</p>
            : loaded && (
              <>
                <div className="app-tbl" role="table" aria-label="Trang App">
                  <div className="app-row head" role="row">
                    <span role="columnheader">Trang</span><span role="columnheader">Bot</span><span role="columnheader">Bản</span><span role="columnheader">Chia sẻ</span><span role="columnheader" className="r">Lượt xem</span><span role="columnheader">Cập nhật</span>
                  </div>
                  {shown.map((p) => {
                    const pill = sharePill(p)
                    const b = bots.data?.find((x) => x.id === p.botId)
                    return (
                      <a key={p.id} className="app-row" role="row" href={appPath(p.id)} onClick={(e) => { e.preventDefault(); navigate(appPath(p.id)) }}>
                        <span role="cell" className="app-t"><AppThumb pageId={p.id} title={p.title} /><span className="app-tn"><b>{p.title}</b><small>{p.slug}</small></span></span>
                        <span role="cell" className="app-bot">{b && <Mascot id={b.mascot} size={18} />}<span>{p.botName}</span></span>
                        <span role="cell" className="num">{p.latestVersion}{p.pinnedVersion != null && <small> ghim {p.pinnedVersion}</small>}</span>
                        <span role="cell"><span className={`app-pill ${pill.tone}`}>{pill.text}</span></span>
                        <span role="cell" className="r app-views">
                          {p.public ? <><span className="num">{num.format(p.viewCount)}</span>{p.viewCount > 0 && <i className="app-bar-v" style={{ width: `${Math.max(2, Math.round((p.viewCount / max) * 100))}%` }} />}</> : <span className="faint">—</span>}
                        </span>
                        <span role="cell" className="app-up">{ago(p.updatedAt)}</span>
                      </a>
                    )
                  })}
                </div>
                <p className="app-foot">{shown.length} trang · tổng {num.format(total)} lượt xem từ link công khai</p>
              </>
            )}
        </div>
      </div>
    </div>
  )
}
