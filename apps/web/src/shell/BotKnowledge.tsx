import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { kbPath, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { errText, type KbCollection } from '../kb/types.ts'
import '../styles/bot-caps.css'
import { PanelSec } from './PanelSec.tsx'

type BotKb = { collectionIds: string[]; docsOnly: boolean; required?: string[] }
const fmt = (n: number) => n.toLocaleString('vi-VN')
/** Hệ quả của chế độ "Chỉ trả lời theo tài liệu" (bản vẽ "4. Cài đặt bot"). */
const DOCS_ONLY = [
  'Không đọc, không ghi memory; không tự nhớ sau mỗi lượt.',
  'Không tìm web, không đọc trang web.',
  'Phải tìm trong Kho trước khi trả lời; không thấy thì nói không tìm thấy.',
  'Tool máy tính, kết nối vẫn theo cài đặt của bot.',
]
/** Dòng phụ của bộ công ty: người không phải quản trị không đọc được tên phòng ban, nên chỉ nói toàn công ty hay một phần. */
const orgScopeText = (c: KbCollection) => (!c.orgScope || c.orgScope.all ? 'Toàn công ty' : 'Một số phòng ban, space')

/**
 * Mục "Kho kiến thức" trong ngăn bot (bản vẽ "4. Cài đặt bot", chuyển thành PanelSec): chọn bộ của space và bộ công ty trong phạm vi,
 * công tắc "Chỉ trả lời theo tài liệu, không nhớ". Người không quản lý được bot chỉ xem bộ nào đang gán (theo kb.list), không gọi bots.kb.get.
 */
export function BotKnowledge({ bot }: { bot: { id: string; spaceId: string; name: string; canManage?: boolean } }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const uid = useId()
  const key = ['bot-kb', bot.id]
  const canManage = !!bot.canManage
  const cols = useQuery({ queryKey: ['kb-list', bot.spaceId], queryFn: () => rpc.kb.list({ spaceId: bot.spaceId }) })
  const cur = useQuery({ queryKey: key, queryFn: () => rpc.bots.kb.get({ botId: bot.id }), enabled: canManage })
  const [note, setNote] = useState<{ text: string; err: boolean } | null>(null)
  const set = useMutation({
    mutationFn: (v: { collectionIds: string[] } | { docsOnly: boolean }) => rpc.bots.kb.set({ botId: bot.id, ...v }),
    onMutate: () => setNote(null),
    onSuccess: (r) => {
      qc.setQueryData<BotKb>(key, (old) => ({ collectionIds: r.collectionIds, docsOnly: r.docsOnly, required: old?.required ?? [] }))
      if (r.docsOnlyOff) setNote({ text: `Bot "${bot.name}" không còn bộ tài liệu nào nên đã tắt "Chỉ trả lời theo tài liệu".`, err: false })
      void qc.invalidateQueries({ queryKey: ['kb-list'] })
    },
    onError: (e) => setNote({ text: errText(e), err: true }),
  })
  // Quyền đổi đã mất (bots.kb.get FORBIDDEN): xem như chỉ đọc, không hiện lỗi thô.
  const forbidden = (cur.error as { code?: string } | null)?.code === 'FORBIDDEN'
  const readOnly = !canManage || forbidden
  const list = cols.data ?? []
  const chosen = new Set(readOnly ? list.filter((c) => c.bots.some((b) => b.id === bot.id)).map((c) => c.id) : cur.data?.collectionIds ?? [])
  // Bộ bắt buộc của công ty: luôn có, khoá, không đổi được ở đây. Người chỉ đọc không gọi bots.kb.get nên lấy cờ từ kb.list.
  const required = new Set(readOnly ? list.filter((c) => c.required).map((c) => c.id) : cur.data?.required ?? [])
  const ready = !!cols.data && (readOnly || !!cur.data)
  const toggle = (id: string, on: boolean) => {
    const ids = (on ? [...chosen, id] : [...chosen].filter((x) => x !== id)).filter((x) => !required.has(x))
    set.mutate({ collectionIds: ids })
  }
  const spaceCols = list.filter((c) => c.scope === 'space')
  const orgCols = list.filter((c) => c.scope === 'org')
  const row = (c: KbCollection) => {
    const req = required.has(c.id)
    return (
      <label key={c.id} className="bkb-row">
        <input type="checkbox" checked={req || chosen.has(c.id)} disabled={req || readOnly || set.isPending} onChange={(e) => toggle(c.id, e.target.checked)} />
        <span className="bkb-name">{c.name}{c.forGuests && <span className="kb-pill">Dành cho khách</span>}</span>
        {req ? <span className="kb-pill neutral"><Icon name="lock" />Bắt buộc (công ty)</span> : <small>{c.scope === 'org' ? orgScopeText(c) : `${fmt(c.sources)} nguồn`}</small>}
        {req && <small className="bkb-req-note">Admin đặt bộ này cho mọi bot. Muốn bỏ, nhờ admin công ty.</small>}
      </label>
    )
  }
  const group = (title: string, items: KbCollection[], empty: string) => (
    <fieldset className="bc-grp bkb-grp">
      <legend>{title}</legend>
      <div className="bc-card">{items.length ? items.map(row) : <p className="bc-empty">{empty}</p>}</div>
    </fieldset>
  )
  const loadErr = cols.error ?? (forbidden ? null : cur.error)
  const docsOnly = !readOnly && !!cur.data?.docsOnly
  const shown = new Set([...chosen, ...required])
  const none = shown.size === 0
  return (
    <PanelSec title="Kho kiến thức" meta={ready && shown.size > 0 ? `${shown.size} bộ` : undefined}>
      <div className="bcap bkb">
        <p className="bkb-lead">Bot chỉ tìm trong các bộ được chọn và trích nguồn khi trả lời.</p>
        {loadErr && (
          <div className="kb-load-err" role="alert"><span>{errText(loadErr)}</span>
            <button type="button" className="cmp-btn sm" onClick={() => { void cols.refetch(); if (canManage) void cur.refetch() }}>Thử lại</button></div>
        )}
        {ready && (<>
          {list.length === 0 && (
            <p className="bc-empty">Space này chưa có bộ tài liệu nào. <button type="button" className="bc-link" onClick={() => navigate(kbPath())}>Mở Kho kiến thức</button></p>
          )}
          {list.length > 0 && group('Của space này', spaceCols, 'Space này chưa có bộ tài liệu nào.')}
          {orgCols.length > 0 && group('Của công ty (trong phạm vi của anh)', orgCols, '')}
          {readOnly ? <p className="bkb-ro">Chỉ người quản lý bot mới đổi được bộ tài liệu và chế độ trả lời.</p> : (
            <div className={none ? 'bc-sw bkb-sw is-locked' : 'bc-sw bkb-sw'}>
              <div className="bc-sw-t">
                <span className="bc-sw-h" id={`${uid}-h`}>Chỉ trả lời theo tài liệu, không nhớ</span>
                <span className="bc-sw-d" id={`${uid}-d`}>{none ? 'Chọn ít nhất một bộ tài liệu để bật.' : 'Hợp cho bot hỏi đáp nội bộ: câu trả lời luôn có nguồn, không lẫn ghi chú riêng.'}</span>
                <ul className="bkb-list">{DOCS_ONLY.map((t) => <li key={t}>{t}</li>)}</ul>
              </div>
              <input type="checkbox" className="switch" role="switch" aria-checked={docsOnly} aria-labelledby={`${uid}-h`} aria-describedby={`${uid}-d`}
                checked={docsOnly} disabled={none || set.isPending} onChange={(e) => set.mutate({ docsOnly: e.target.checked })} />
            </div>
          )}
        </>)}
        {note && <p className={note.err ? 'form-error small' : 'kb-msg'} role={note.err ? 'alert' : 'status'}>{note.text}</p>}
      </div>
    </PanelSec>
  )
}
