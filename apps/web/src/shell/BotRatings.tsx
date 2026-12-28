import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { OPEN_IMPROVE, type BotListItem } from '@aris/contracts'
import type { z } from 'zod'
import { useRpc } from '../lib/rpc.ts'
import { fmtDay } from '../lib/time.ts'
import { RatingList, type RatingRowT } from '../ratings/RatingList.tsx'
import { RatingStats } from '../ratings/RatingStats.tsx'
import { ratingsKey, testsKey } from './bot-version-keys.ts'
import { TestCaseEditor } from './BotTests.tsx'

type BotT = z.infer<typeof BotListItem>
const STATUS: Record<string, string> = { analyzing: 'Đang phân tích đánh giá…', ready: 'Có đề xuất sửa, chờ bạn chọn', testing: 'Đang chạy thử đề xuất…', tested: 'Đã chạy thử, chờ bạn áp dụng' }

/** NC20: tab Đánh giá của bot (bản vẽ bảng 2, 7b): băng Cần xem, số liệu, danh sách, các lần cải thiện. */
export function BotRatings({ bot, meId, onImprove }: { bot: BotT; meId?: string | null; onImprove?: () => void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const key = ratingsKey(bot.id)
  const summary = useQuery({ queryKey: [...key, 'summary'], queryFn: () => rpc.bots.ratings.summary({ botId: bot.id, days: 30 }) })
  const session = useQuery({ queryKey: ['bot-improve', bot.id], queryFn: () => rpc.bots.improve.get({ botId: bot.id }) })
  const history = useQuery({ queryKey: ['bot-improve-history', bot.id], queryFn: () => rpc.bots.improve.history({ botId: bot.id }) })
  const clear = useMutation({
    mutationFn: () => rpc.bots.ratings.clear({ botId: bot.id }),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['bots'] }) },
  })
  const [editor, setEditor] = useState<null | { initial: { message: string; rubric: string }; ratingId: string }>(null)
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: key }), qc.invalidateQueries({ queryKey: testsKey(bot.id) })])
  const addCase = async (r: RatingRowT) => {
    const p = await rpc.bots.ratings.prefill({ botId: bot.id, ratingId: r.id })
    if (p.testCaseId) { await refresh(); return }
    setEditor({ initial: { message: p.message, rubric: p.rubric }, ratingId: r.id })
  }
  const nr = bot.needsReview
  const open = session.data && OPEN_IMPROVE.includes(session.data.status) ? session.data : null
  const hist = history.data ?? []
  return (
    <div className="rt">
      {open ? (
        <div className="rt-session" role="status">
          <span>{STATUS[open.status] ?? 'Đang cải thiện bot'}</span>
          {onImprove && <button type="button" className="ghost sm" onClick={onImprove}>Mở</button>}
        </div>
      ) : nr ? (
        <div className="rt-band">
          <h3>Cần xem</h3>
          <p>{`${nr.down} 👎 và ${nr.failed} lượt lỗi${nr.version != null ? ` từ khi áp phiên bản ${nr.version} (${fmtDay(new Date(nr.since))})` : ` từ ${fmtDay(new Date(nr.since))}`}`}</p>
          <div className="rt-band-acts">
            <button type="button" className="ghost sm" disabled={clear.isPending} onClick={() => clear.mutate()}>Đã xem</button>
            {onImprove && <button type="button" className="btn-primary sm" onClick={onImprove}>Cải thiện bot</button>}
          </div>
          {clear.isError && <p className="form-error small" role="alert">{(clear.error as Error).message}</p>}
        </div>
      ) : onImprove ? (
        <div className="rt-improve"><button type="button" className="btn-primary sm" onClick={onImprove}>Cải thiện bot</button></div>
      ) : null}
      {summary.isError && <p className="form-error small" role="alert">{(summary.error as Error).message}</p>}
      {summary.data && <RatingStats summary={summary.data} />}
      <RatingList scope={key} meId={meId} fetcher={(filter, cursor) => rpc.bots.ratings.list({ botId: bot.id, filter: { days: 30, ...filter }, cursor })} onAddTestCase={addCase} />
      {hist.length > 0 && (
        <details className="rt-history">
          <summary>Các lần cải thiện</summary>
          <ul>
            {hist.map((h) => (
              <li key={h.id}>{`${fmtDay(new Date(h.createdAt))} · ${h.by} · ${h.status === 'applied' ? `đã áp bản ${h.appliedVersion ?? ''}`.trim() : h.status === 'discarded' ? 'đã bỏ' : h.status === 'failed' ? 'lỗi' : h.status === 'stale' ? 'Hết hạn' : 'chưa áp'} · ${h.changeCount} thay đổi`}</li>
            ))}
          </ul>
        </details>
      )}
      {editor && <TestCaseEditor botId={bot.id} item={null} initial={editor.initial} ratingId={editor.ratingId}
        onDone={() => setEditor(null)} onClose={() => setEditor(null)} />}
    </div>
  )
}
