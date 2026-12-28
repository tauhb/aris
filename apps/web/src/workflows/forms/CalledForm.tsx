// Form kích hoạt "Được gọi": các trường nhập có kiểu mà nơi gọi (workflow khác, bot, trang App) điền vào.
// Ai được gọi (workflow khác, bot, Cho tự gọi) là cài đặt của workflow ở NC25b, không nằm trong đồ: lưu riêng ngay khi đổi (workflows.setCallers).
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { errText } from '../errors.ts'
import { FieldsEditor } from './BotTaskForm.tsx'
import { Check, useSpaceBots, type FormProps } from './shared.tsx'

/** Mã dành cho phần tử và thứ tự của lần chạy con trong bước Lặp. */
const RESERVED = ['item', 'index']
const MAX_BOTS = 20
const NO_CONTROL = 'chỉ chủ bot hoặc quản trị space thêm được'

type Entry = { botId: string; name: string; auto: boolean }

/** Ai được gọi. Thêm bot hay bật tự gọi cho bot mình không điều khiển thì máy chủ từ chối; ở đây khoá sẵn và nói lý do. Máy chủ cũ không trả callers: không hiện. */
function CallersSettings({ workflowId, spaceId }: { workflowId: string; spaceId: string }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const wf = useQuery({ queryKey: ['workflow', workflowId], queryFn: () => rpc.workflows.get({ id: workflowId }) })
  const bots = useSpaceBots(spaceId)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // Hiện ngay điều vừa bấm trong lúc chờ máy chủ; lỗi thì về lại danh sách của máy chủ.
  const [pending, setPending] = useState<{ workflows: boolean; bots: Entry[] } | null>(null)
  const callers = pending ?? wf.data?.callers
  if (!callers) return null
  const list = bots.data ?? []
  const archived = !!wf.data?.archivedAt
  const can = (botId: string) => list.find((b) => b.id === botId)?.canManage ?? false
  const save = async (next: { workflows: boolean; bots: Entry[] }) => {
    setBusy(true); setErr(null); setPending(next)
    try { await rpc.workflows.setCallers({ id: workflowId, callers: { workflows: next.workflows, bots: next.bots.map(({ botId, auto }) => ({ botId, auto })) } }); await qc.invalidateQueries({ queryKey: ['workflow', workflowId] }) }
    catch (e) { setErr(errText(e, 'Không lưu được ai được gọi, thử lại sau.')) }
    finally { setPending(null); setBusy(false) }
  }
  const add = list.filter((b) => !callers.bots.some((c) => c.botId === b.id))
  return (
    <fieldset className="wf-f wf-set wf-who">
      <legend>Ai được gọi</legend>
      <Check label="Workflow khác trong space" checked={callers.workflows} disabled={busy || archived} onChange={(v) => void save({ workflows: v, bots: callers.bots })} />
      <span className="wf-lbl">Bot</span>
      {callers.bots.length > 0 && (
        <ol className="wf-rows">
          {callers.bots.map((b) => (
            <li key={b.botId} className="wf-row">
              <div className="wf-row-top">
                <span className="wf-who-n">{b.name}</span>
                <button type="button" className="btn-text" aria-label={`Bỏ ${b.name}`} disabled={busy || archived}
                  onClick={() => void save({ workflows: callers.workflows, bots: callers.bots.filter((x) => x.botId !== b.botId) })}>Bỏ</button>
              </div>
              <div className="wf-row-sub">
                <label className="wf-chk">
                  <input type="checkbox" aria-label={`Tự gọi, không cần thẻ: ${b.name}`} checked={b.auto} disabled={busy || archived || (!b.auto && !can(b.botId))}
                    onChange={(e) => void save({ workflows: callers.workflows, bots: callers.bots.map((x) => (x.botId === b.botId ? { ...x, auto: e.target.checked } : x)) })} />
                  <span>Tự gọi, không cần thẻ</span>
                </label>
              </div>
            </li>
          ))}
        </ol>
      )}
      {adding ? (
        <select aria-label="Chọn bot được gọi" value="" disabled={busy || archived} onChange={(e) => { const id = e.target.value; setAdding(false); if (id) void save({ workflows: callers.workflows, bots: [...callers.bots, { botId: id, name: list.find((x) => x.id === id)?.name ?? '', auto: false }] }) }}>
          <option value="">Chọn bot…</option>
          {add.map((b) => <option key={b.id} value={b.id} disabled={!b.canManage}>{b.canManage ? b.name : `${b.name} (${NO_CONTROL})`}</option>)}
        </select>
      ) : (
        <button type="button" className="btn-text wf-add" disabled={busy || archived || callers.bots.length >= MAX_BOTS || add.length === 0} onClick={() => setAdding(true)}><Icon name="plus" />Thêm bot</button>
      )}
      {bots.data && add.length === 0 && callers.bots.length < MAX_BOTS && <small className="wf-hint">Space chưa có bot nào khác để thêm.</small>}
      {callers.bots.length >= MAX_BOTS && <small className="wf-hint">{`Tối đa ${MAX_BOTS} bot.`}</small>}
      {err && <p className="form-error" role="alert">{err}</p>}
      <small className="wf-hint">Vẫn hiện thẻ khi người chat chưa đồng ý các thao tác ghi, hoặc cuộc chat có dữ liệu ngoài. Bot ở kênh khách và phiên nhóm không gọi được.</small>
    </fieldset>
  )
}

/** Trang App gắn workflow này (gắn ở tab Quy trình của trang) và "Cho trang đọc kết quả" (mặc định tắt; tắt thì trang chỉ nhận trạng thái). Máy chủ cũ không trả appOutput: không hiện. */
function AppPagesSettings({ workflowId }: { workflowId: string }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const wf = useQuery({ queryKey: ['workflow', workflowId], queryFn: () => rpc.workflows.get({ id: workflowId }) })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [pending, setPending] = useState<boolean | null>(null)
  const d = wf.data
  if (!d || d.appOutput === undefined) return null
  const pages = d.appPages ?? []
  const on = pending ?? d.appOutput
  const save = async (v: boolean) => {
    setBusy(true); setErr(null); setPending(v)
    try { await rpc.workflows.setAppOutput({ id: workflowId, on: v }); await qc.invalidateQueries({ queryKey: ['workflow', workflowId] }) }
    catch (e) { setErr(errText(e, 'Không lưu được, thử lại sau.')) }
    finally { setPending(null); setBusy(false) }
  }
  return (
    <fieldset className="wf-f wf-set wf-who">
      <legend>Trang App</legend>
      {pages.length > 0
        ? (
          <ol className="wf-rows">
            {pages.map((p) => (
              <li key={p.pageId} className="wf-row"><div className="wf-row-top"><span className="wf-who-n">{p.title}<small className="wf-hint wf-app-key">{p.key}</small></span></div></li>
            ))}
          </ol>
        )
        : <small className="wf-hint">Chưa trang App nào gắn workflow này. Chủ bot của trang gắn ở tab Quy trình của trang.</small>}
      <Check label="Cho trang đọc kết quả" checked={on} disabled={busy || !!d.archivedAt} onChange={(v) => void save(v)} />
      <small className="wf-hint">Tắt thì trang chỉ biết lần chạy đã gửi và trạng thái, không đọc được kết quả của bước Trả kết quả.</small>
      {err && <p className="form-error" role="alert">{err}</p>}
    </fieldset>
  )
}

export function CalledForm({ cfg, set, usedKeys, workflowId, spaceId }: FormProps) {
  return (
    <>
      <FieldsEditor legend="Trường đầu vào" addLabel="Thêm trường đầu vào" fields={cfg.fields ?? []} usedKeys={usedKeys} reserved={RESERVED} onChange={(fields) => set({ fields })} />
      <small className="wf-hint">Workflow này không tự chạy: chỉ chạy khi workflow khác, bot hoặc trang App gọi tới, và nơi gọi điền các trường này. Tối đa 20 trường; mã item và index dành cho bước Lặp.</small>
      <CallersSettings workflowId={workflowId} spaceId={spaceId} />
      <AppPagesSettings workflowId={workflowId} />
    </>
  )
}
