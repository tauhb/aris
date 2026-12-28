import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { useRpc } from '../lib/rpc.ts'
import { GapPanel } from './GapPanel.tsx'
import { errText, gapAgo, type KbCollection } from './types.ts'

type Status = 'open' | 'covered' | 'dismissed'
const FILTERS: Array<[Status, string]> = [['open', 'Mở'], ['covered', 'Đã phủ'], ['dismissed', 'Bỏ qua']]
const EMPTY: Record<Status, string> = { open: '', covered: 'Chưa có chủ đề nào được phủ.', dismissed: 'Chưa bỏ qua chủ đề nào.' }

/**
 * Tab "Lỗ hổng" của một bộ (bản vẽ bảng 1, 2): bộ lọc Mở / Đã phủ / Bỏ qua kèm số, dòng "N câu chưa gom", nút "Gom ngay",
 * danh sách chủ đề và panel chủ đề (cột phải trên máy tính, màn toàn trang trên điện thoại).
 * admin: trang Quản trị đọc bộ công ty qua admin.kb.gaps; không có space nên không có "Gom ngay".
 */
export function GapsTab({ collectionId, spaceId, admin = false, collection }: { collectionId: string; spaceId?: string; admin?: boolean; collection?: KbCollection }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const phone = useMedia(MQ.phone)
  const [status, setStatus] = useState<Status>('open')
  const [sel, setSel] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [spaceName, setSpaceName] = useState('')
  const scope = admin || !spaceId ? 'admin' : spaceId
  const list = useQuery({
    queryKey: ['kb-gaps', scope, collectionId],
    queryFn: async () => {
      if (admin || !spaceId) return { ...(await rpc.admin.kb.gaps({ collectionId })), ungrouped: 0 }
      return rpc.kb.gaps.list({ spaceId, collectionId })
    },
  })
  const bots = useQuery({ queryKey: ['bots', spaceId], queryFn: () => rpc.bots.list({ spaceId: spaceId! }), enabled: !!spaceId && !admin })
  // Quản trị đọc tên bot của mọi space; không đọc được thì chỉ ghi số bot.
  const adminBots = useQuery({ queryKey: ['admin', 'people-bots'], queryFn: () => rpc.admin.people.bots({}), enabled: admin || !spaceId, retry: false })
  const cols = useQuery({ queryKey: ['kb-list', spaceId], queryFn: () => rpc.kb.list({ spaceId: spaceId! }), enabled: !!spaceId && !admin })
  const group = useMutation({
    mutationFn: () => rpc.kb.gaps.group({ spaceId: spaceId! }),
    onMutate: () => setMsg(null),
    onSuccess: async (r) => { setMsg(r.grouped ? `Đã gom ${r.grouped} câu.` : 'Không có câu mới để gom.'); await qc.invalidateQueries({ queryKey: ['kb-gaps'] }) },
  })
  const isAdmin = admin || !spaceId
  const all0 = list.data?.topics ?? []
  // Chủ đề của admin kèm tên space (admin.kb.gaps); bộ lọc Space chỉ liệt kê space đang có chủ đề.
  const spaceOf = (t: object) => (t as { spaceName?: string }).spaceName ?? ''
  const spaceNames = [...new Set(all0.map(spaceOf).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'vi'))
  const topics = isAdmin && spaceName ? all0.filter((t) => spaceOf(t) === spaceName) : all0
  const count = (s: Status) => topics.filter((t) => t.status === s).length
  const shown = topics.filter((t) => t.status === status)
  const botName = (id: string) => (isAdmin ? adminBots.data?.find((b) => b.id === id)?.name : bots.data?.find((b) => b.id === id)?.name)
  // Bộ đích: các bộ ghi được trong space; bộ đang xem luôn có mặt dù danh sách chưa về.
  const all = admin || !spaceId ? [] : cols.data ?? []
  const options = [...(collection && !all.some((c) => c.id === collection.id) ? [collection] : []), ...all].filter((c) => c.canEdit)
  const open = sel && topics.some((t) => t.id === sel) ? sel : null
  return (
    <div className="gap-tab">
      <div className="gap-bar">
        <div className="gap-filter seg" role="radiogroup" aria-label="Lọc trạng thái">
          {FILTERS.map(([s, label]) => (
            <button key={s} type="button" role="radio" aria-checked={status === s} onClick={() => setStatus(s)}>{label} <span className="gap-n">{count(s)}</span></button>
          ))}
        </div>
        {isAdmin && spaceNames.length > 0 && (
          <select className="gap-space" aria-label="Space" value={spaceName} onChange={(e) => setSpaceName(e.target.value)}>
            <option value="">Tất cả space</option>
            {spaceNames.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        )}
        {!admin && spaceId && (<>
          <span className="gap-ungrouped">{list.data ? `${list.data.ungrouped} câu chưa gom` : ''}</span>
          <button type="button" className="cmp-btn sm" disabled={group.isPending} onClick={() => group.mutate()}>{group.isPending ? 'Đang gom…' : 'Gom ngay'}</button>
        </>)}
      </div>
      {group.isError && <p className="form-error" role="alert">{errText(group.error)}</p>}
      {msg && !group.isError && <p className="kb-msg" role="status">{msg}</p>}
      {list.isError && <div className="kb-load-err" role="alert"><span>{errText(list.error)}</span><button type="button" className="cmp-btn sm" onClick={() => void list.refetch()}>Thử lại</button></div>}
      {list.data && (
        <div className="gap-split" data-open={open ? 'true' : undefined}>
          <section aria-label="Danh sách chủ đề" className="gap-col">
            {shown.length === 0 ? (
              status === 'open' ? (
                <div className="gap-empty">
                  <Icon name="check" />
                  <strong>Chưa có câu nào bot không trả lời được</strong>
                  <span>Lỗ hổng xuất hiện khi bot tìm trong Kho mà câu trả lời không trích được nguồn nào. Lượt chạy thử và ô Thử tìm không tính.</span>
                </div>
              ) : <p className="kb-none">{EMPTY[status]}</p>
            ) : (
              <ul className="kbg-list">
                {shown.map((t) => {
                  const names = t.botIds.map(botName).filter(Boolean)
                  // Quản trị chưa biết tên bot thì chỉ ghi số bot.
                  const who = names.length ? names.join(', ') : isAdmin && t.botIds.length ? `${t.botIds.length} bot` : ''
                  return (
                    <li key={t.id}>
                      <button type="button" className="gap-card" aria-current={open === t.id ? 'true' : undefined} onClick={() => setSel(t.id)}>
                        <span className="gap-card-h"><span className="gap-card-t">{t.title}</span><span className="gap-card-when">{gapAgo(t.lastAskedAt)}</span></span>
                        <span className="gap-card-m">{[`${t.questionCount} lần hỏi`, `${t.runCount} lượt`, who].filter(Boolean).join(' · ')}</span>
                        {t.examples.length > 0 && <span className="gap-card-ex">{t.examples.map((e) => `"${e}"`).join(' · ')}</span>}
                        <span className="gap-card-tags">
                          {(t.draftState === 'queued' || t.draftState === 'drafting') && <span className="tag acc">Đang viết nháp…</span>}
                          {t.draftState === 'ready' && <span className="tag">Có nháp</span>}
                          {t.draftState === 'error' && <span className="tag neg">Lỗi nháp</span>}
                          {isAdmin && spaceOf(t) && <span className="tag">{spaceOf(t)}</span>}
                          {t.guest && <span className="tag warn">Khách hỏi</span>}
                          {t.status === 'covered' && t.newSinceCovered > 0 && <span className="tag warn">{`${t.newSinceCovered} câu mới`}</span>}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
            {isAdmin && <p className="kb-note">Chủ đề gom từ câu hỏi của nhân viên ở mọi space có bot dùng bộ này. Chỉ owner và admin xem được trang này. Nháp viết ở đây chỉ thêm được vào bộ công ty.</p>}
            <p className="kb-note">Lỗ hổng là câu bot đã tìm trong Kho mà câu trả lời không trích được nguồn nào. Câu được gom theo nghĩa mỗi 15 phút; giữ 90 ngày.</p>
          </section>
          {open && <GapPanel key={open} topicId={open} collectionId={collectionId} collections={options} helperReady={list.data.helperReady} admin={isAdmin} phone={phone} botName={botName} onClose={() => setSel(null)} />}
        </div>
      )}
    </div>
  )
}
