import { useEffect, useRef, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { BotVersionItem } from '@aris/contracts'
import type { z } from 'zod'
import { Icon } from '../components/Icon.tsx'
import { downloadText } from '../lib/download.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtDayTime, fmtHm } from '../lib/time.ts'
import { ApplyDialog } from './ApplyDialog.tsx'
import { BotCompare, type VersionRef } from './BotCompare.tsx'
import { BotTests } from './BotTests.tsx'
import { draftKey, testsKey, versionsKey } from './bot-version-keys.ts'
import { FloatMenu } from './SectionMenu.tsx'

export { draftKey, testsKey, versionsKey }
type Item = z.infer<typeof BotVersionItem>

const SOURCE: Record<Item['source'], string> = {
  initial: 'Bản đầu', panel: 'Ngăn bot', chat: 'Chat', undo: 'Hoàn tác', restore: 'Quay về', draft: 'Áp nháp', skill: 'Sửa skill', drift: 'Đổi ngoài lịch sử',
}
const PAGE = 10

const CONFIG_KEYS = ['bot-skills', 'bot-models', 'bot-conns', 'approvals', 'memory-review', 'bot-kb']
const botRow = (data: unknown, botId: string) => JSON.stringify((data as { id: string }[] | undefined)?.find?.((b) => b.id === botId) ?? null)

/**
 * Cấu hình bot đổi ở ngăn (hàng bot, skill, model, kết nối, chế độ duyệt, tự nhớ, kho kiến thức, giọng) có thể ra bản mới:
 * nạp lại danh sách phiên bản. Không nghe nháp, phiên bản, câu thử, chat.
 */
export function useRefreshOnConfig(botId: string) {
  const qc = useQueryClient()
  useEffect(() => {
    let last = botRow(qc.getQueryData(['bots']), botId)
    return qc.getQueryCache().subscribe((e) => {
      if (e.type !== 'updated' || e.action.type !== 'success') return
      const k = e.query.queryKey
      if (k[0] === 'bots') {
        const data = e.query.state.data as { id: string }[] | undefined
        if (!Array.isArray(data) || !data.some((b) => b.id === botId)) return
        const mine = botRow(data, botId)
        if (mine === last) return
        last = mine
      } else if (!((CONFIG_KEYS.includes(String(k[0])) && k[1] === botId) || (k[0] === 'voice' && k[1] === 'bot' && k[2] === botId))) return
      void qc.invalidateQueries({ queryKey: versionsKey(botId) })
    })
  }, [qc, botId])
}

/** "Hôm nay 14:20", "Hôm qua 09:05", còn lại "24/11 16:40". */
function fmtWhen(at: Date, now = new Date()): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((day(now) - day(at)) / 86_400_000)
  return days <= 0 ? `Hôm nay ${fmtHm(at)}` : days === 1 ? `Hôm qua ${fmtHm(at)}` : fmtDayTime(at)
}

function sub(v: Item): string {
  const src = v.source === 'restore' && v.restoredFrom ? `Quay về bản ${v.restoredFrom}` : SOURCE[v.source]
  return [src, v.by.me ? 'Bạn' : v.by.name, fmtWhen(new Date(v.createdAt))].filter(Boolean).join(' · ')
}

/** Mục Phiên bản trong ngăn bot (bản vẽ màn 1): danh sách bản, chọn hai bản để so sánh, quay về, tạo nháp. */
export function BotVersions({ botId, botName, canControl, onLive, hasDraft = false, onDraft }: {
  botId: string; botName: string; canControl: boolean; onLive?: (live: number) => void
  /** Bot đã có nháp: nút đổi thành "Mở nháp". */
  hasDraft?: boolean
  /** Chuyển ngăn bot sang chế độ nháp (và mở khung Chạy thử). */
  onDraft?: () => void
}) {
  const rpc = useRpc(); const qc = useQueryClient()
  const q = useInfiniteQuery({
    queryKey: versionsKey(botId),
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => rpc.bots.versions.list({ botId, before: pageParam, limit: PAGE }),
    getNextPageParam: (last) => (last.hasMore ? last.items.at(-1)?.version : undefined),
  })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []
  const live = q.data?.pages[0]?.live ?? 0
  useEffect(() => { onLive?.(live) }, [live, onLive])
  useRefreshOnConfig(botId)
  const [picked, setPicked] = useState<number[]>([])
  const [view, setView] = useState<null | { kind: 'compare'; a: VersionRef; b: VersionRef } | { kind: 'restore'; version: number }>(null)
  const [menu, setMenu] = useState<null | { version: number; x: number; y: number }>(null)
  const [part, setPart] = useState<'versions' | 'tests'>('versions')
  const tests = useQuery({ queryKey: testsKey(botId), queryFn: () => rpc.bots.tests.list({ botId }) })
  const toggle = (v: number) => setPicked((p) => (p.includes(v) ? p.filter((x) => x !== v) : p.length >= 2 ? [p[1]!, v] : [...p, v]))
  const makeDraft = useMutation({
    mutationFn: () => rpc.bots.draft.create({ botId }),
    onSuccess: async (d) => { qc.setQueryData(draftKey(botId), d); await qc.invalidateQueries({ queryKey: draftKey(botId) }); onDraft?.() },
  })
  const exportMd = useMutation({ mutationFn: (version: number) => rpc.bots.versions.export({ botId, version }), onSuccess: (r) => downloadText(r.filename, r.text, 'text/markdown') })
  const compare = () => { const [x, y] = [...picked].sort((m, n) => m - n); if (x !== undefined && y !== undefined) setView({ kind: 'compare', a: x, b: y }) }
  const btns = useRef(new Map<number, HTMLButtonElement>())
  return (
    <div className="ver">
      <div className="ver-head">
        <b>{live ? `Đang dùng bản ${live}` : 'Phiên bản'}</b>
      </div>
      <div className="ver-chips" role="tablist" aria-label="Phiên bản và bộ câu thử">
        <button type="button" role="tab" aria-selected={part === 'versions'} onClick={() => setPart('versions')}>Phiên bản</button>
        <button type="button" role="tab" aria-selected={part === 'tests'} onClick={() => setPart('tests')}>{`Bộ câu thử · ${tests.data?.length ?? 0}`}</button>
      </div>
      {part === 'tests' && <BotTests botId={botId} canControl={canControl} live={live} />}
      {part === 'versions' && <>
      <div className="ver-acts">
        {canControl && <button type="button" className="btn-primary ver-draft" disabled={makeDraft.isPending} onClick={() => (hasDraft ? onDraft?.() : makeDraft.mutate())}>{hasDraft ? 'Mở nháp' : 'Sửa thử trong nháp'}</button>}
        <button type="button" className="ghost ver-cmp" disabled={picked.length !== 2} onClick={compare}>{`So sánh (${picked.length})`}</button>
      </div>
      {makeDraft.error && <p className="form-error small" role="alert">{(makeDraft.error as Error).message}</p>}
      {exportMd.error && <p className="form-error small" role="alert">{(exportMd.error as Error).message}</p>}
      {q.isError && <p className="form-error small" role="alert">{(q.error as Error).message}</p>}
      <ul className="ver-list">
        {items.map((v) => {
          const isLive = v.version === live
          const warn = v.widens.length > 0
          const t = v.tests
          return (
            <li key={v.version} className={`ver-row${isLive ? ' live' : ''}`}>
              <label className="ver-pick"><input type="checkbox" checked={picked.includes(v.version)} onChange={() => toggle(v.version)} aria-label={`Chọn bản ${v.version} để so sánh`} /></label>
              <span className="ver-main">
                <span className="ver-t"><b>{`Bản ${v.version}`}</b>{isLive && <span className="ver-live">Đang dùng</span>}</span>
                <span className="ver-sub">{sub(v)}</span>
                {v.note && <span className="ver-note-t">{`"${v.note}"`}</span>}
                {v.changes.length > 0 && <span className={`ver-chg${warn ? ' warn' : ''}`}>{`Đổi: ${v.changes.join(', ')}`}</span>}
                {t && <span className={`ver-test${t.regressed > 0 ? ' bad' : ''}`}>{`Bộ thử ${t.candidatePass}/${t.total} đạt · bản trước ${t.baselinePass}/${t.total}`}</span>}
              </span>
              {!isLive && (
                <span className="ver-end">
                  {canControl && <button type="button" className="ghost sm" onClick={() => setView({ kind: 'restore', version: v.version })}>Quay về</button>}
                  <button type="button" className="icon-btn sm" aria-label={`Thêm cho bản ${v.version}`} aria-haspopup="menu" aria-expanded={menu?.version === v.version} data-sect-menu
                    ref={(el) => { if (el) btns.current.set(v.version, el); else btns.current.delete(v.version) }}
                    onClick={() => {
                      if (menu?.version === v.version) { setMenu(null); return }
                      const r = btns.current.get(v.version)!.getBoundingClientRect()
                      setMenu({ version: v.version, x: r.right - 200, y: r.bottom + 4 })
                    }}><Icon name="more" /></button>
                </span>
              )}
            </li>
          )
        })}
      </ul>
      {q.isPending && <p className="faint small">Đang tải…</p>}
      {q.hasNextPage && <button type="button" className="ver-more" disabled={q.isFetchingNextPage} onClick={() => { void q.fetchNextPage() }}>Xem thêm</button>}
      </>}
      {menu && (
        <FloatMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} label={`Thao tác với bản ${menu.version}`}>
          <button type="button" role="menuitem" className="lead" onClick={() => { const v = menu.version; setMenu(null); exportMd.mutate(v) }}><Icon name="download" /><span>Tải .md</span></button>
          <button type="button" role="menuitem" className="lead" onClick={() => { const v = menu.version; setMenu(null); setView({ kind: 'compare', a: v, b: live }) }}><Icon name="history" /><span>So với bản đang dùng</span></button>
        </FloatMenu>
      )}
      {view?.kind === 'compare' && (
        <BotCompare botId={botId} botName={botName} initial={{ a: view.a, b: view.b }}
          onRestore={canControl ? (version) => setView({ kind: 'restore', version }) : undefined} onClose={() => setView(null)} />
      )}
      {view?.kind === 'restore' && <ApplyDialog botId={botId} botName={botName} mode={{ kind: 'restore', version: view.version }} onClose={() => setView(null)} />}
    </div>
  )
}
