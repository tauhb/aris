// Form của các kích hoạt: chạy tay, theo lịch, webhook, dòng trong bảng, tin kênh, biểu mẫu, email tới.
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { DEFAULT_TZ } from '../../routines/format.ts'
import { ScheduleFields, schedFormOf, scheduleOf, type SchedForm, type ScheduleValue } from '../../routines/ScheduleFields.tsx'
import { FilterPopover, filterReady } from '../../tables/FilterPopover.tsx'
import type { Filter } from '@aris/contracts/tables'
import { cleanMailTerm, mailTermUnusable } from '@aris/contracts/workflows'
import { useTyping } from '../typing.ts'
import { FieldsEditor, FORM_FIELDS } from './BotTaskForm.tsx'
import { Check, ConfirmAction, CopyLine, Field, PickStatus, useChannelTargets, useSpaceChannels, useSpaceTables, useTable, useTablePick, type FormProps } from './shared.tsx'

const errText = (e: unknown, fb: string) => (e instanceof Error && e.message ? e.message : fb)

export function ManualForm({ cfg, set, usedKeys }: FormProps) {
  return (
    <>
      <FieldsEditor legend="Trường đầu vào" addLabel="Thêm trường đầu vào" fields={cfg.fields ?? []} usedKeys={usedKeys} onChange={(fields) => set({ fields })} />
      <small className="wf-hint">Người bấm Chạy sẽ nhập các trường này; các bước sau dùng chúng làm biến.</small>
    </>
  )
}

export function ScheduleForm({ cfg, set }: FormProps) {
  const base: ScheduleValue = cfg.schedule && typeof cfg.schedule === 'object' ? cfg.schedule : { kind: 'schedule', every: 'day', at: '09:00' }
  const [form, setForm] = useState<SchedForm>(() => schedFormOf(base))
  // Hoàn tác/khôi phục đổi config từ ngoài: kéo ô nhập theo config.
  const baseKey = JSON.stringify(base)
  useEffect(() => { if (JSON.stringify(scheduleOf(form)) !== baseKey) setForm(schedFormOf(base)) }, [baseKey])
  const tz: string = cfg.timezone || DEFAULT_TZ
  return (
    <>
      <ScheduleFields value={form} tz={tz} onTz={(timezone) => set({ timezone })}
        onChange={(p) => { const next = { ...form, ...p }; setForm(next); set({ schedule: scheduleOf(next) }) }} />
      <small className="wf-hint">Bỏ lỡ lượt chạy (máy chủ tắt) thì gộp các lượt lỡ vào một lần chạy.</small>
    </>
  )
}

export function WebhookForm({ trigger, workflowId, onKey }: FormProps) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const url = trigger.webhookUrl
  const rotate = async () => {
    setBusy(true); setErr(null)
    try {
      const r = await rpc.workflows.rotateKey({ id: workflowId })
      onKey(r.key)
      // Khoá cũ đã hết hiệu lực: làm mới thông tin workflow đang giữ trong cache.
      await Promise.all([qc.invalidateQueries({ queryKey: ['workflow', workflowId] }), qc.invalidateQueries({ queryKey: ['workflows'] })])
    } catch (e) { setErr(errText(e, 'Không tạo được khoá mới.')) } finally { setBusy(false) }
  }
  const curl = `curl -X POST '${url ?? '<địa chỉ webhook>'}' -H 'x-aris-key: <khoá webhook>' -H 'content-type: application/json' -d '{"vi_du":"nội dung"}'`
  return (
    <>
      <div className="wf-f"><span className="wf-lbl">Địa chỉ webhook</span>
        {url ? <CopyLine text={url} label="địa chỉ webhook" /> : <p className="wf-note">Xuất bản và bật workflow để có địa chỉ webhook.</p>}
      </div>
      <div className="wf-f"><span className="wf-lbl">Ví dụ gọi</span><pre className="wf-pre"><code>{curl}</code></pre></div>
      <div className="wf-f">
        <ConfirmAction label="Tạo khoá mới" icon="key" className="btn-text wf-add" disabled={!url || busy} question="Khoá cũ sẽ ngừng dùng được ngay; nơi nào đang gọi webhook bằng khoá cũ sẽ bị từ chối." confirmLabel="Tạo khoá mới" onConfirm={() => void rotate()} />
        <small className="wf-hint">Khoá chỉ hiện một lần. Tạo khoá mới thì khoá cũ không còn dùng được. Nội dung gửi tối đa 64 KB, các bước sau đọc bằng biến body của bước này.</small>
        {err && <small className="form-error" role="alert">{err}</small>}
      </div>
    </>
  )
}

const WHEN: Array<['created' | 'updated' | 'both', string]> = [['updated', 'Sửa dòng'], ['created', 'Dòng mới'], ['both', 'Cả hai']]

/** Bộ lọc lưu cả điều kiện đang gõ dở trong ô, nhưng chỉ điều kiện đủ giá trị mới vào config (dở dang thì workflow sẽ không bao giờ khớp). */
export function TableRowForm({ cfg, set, spaceId, pickTable, convert }: FormProps) {
  const pick = useTablePick(pickTable)
  const tables = useSpaceTables(spaceId)
  const table = useTable(cfg.tableId ?? '')
  const list = tables.data ?? []
  const saved: Filter[] = cfg.filters ?? []
  const [draft, setDraft] = useState<Filter[]>(saved)
  useTyping('table-row-filters', draft.some((f) => !filterReady(f)))
  useEffect(() => { if (JSON.stringify(draft.filter(filterReady)) !== JSON.stringify(saved)) setDraft(saved) }, [JSON.stringify(saved)])
  const cols = (table.data?.columns ?? []).filter((c) => !c.archived && ['text', 'number', 'date', 'select'].includes(c.type))
  const on: 'created' | 'updated' | 'both' = cfg.on ?? 'created'
  const watch: string[] = cfg.watch ?? []
  const live = (table.data?.columns ?? []).filter((c) => !c.archived)
  const gone = table.data ? watch.filter((w) => !live.some((c) => c.id === w)).length : 0
  return (
    <>
      <Field label="Bảng" hint={tables.error != null ? 'Không tải được danh sách bảng.' : undefined}>
        {(id) => (
          <select id={id} value={cfg.tableId ?? ''} disabled={pick.busy} onChange={(e) => {
            const id = e.target.value
            // Ô bảng đang trống: giữ bộ lọc, nối lại cột theo tên (không bao giờ xoá bộ lọc khi ô đang trống).
            if (!cfg.tableId && id) { pick.run(id, () => set({ tableId: id })); return }
            pick.clear()
            setDraft([]); set({ tableId: id, filters: [], watch: [] })
          }}>
            <option value="">Chọn bảng</option>
            {cfg.tableId && !list.some((t) => t.id === cfg.tableId) && <option value={cfg.tableId}>Bảng không còn</option>}
            {list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
      </Field>
      <PickStatus pick={pick} />
      {cfg.tableId && (
        <Field label="Chạy khi" hint={on === 'created' ? undefined : 'Dòng sửa chỉ chạy khi cột theo dõi đổi giá trị thật. Sửa nhiều lần trong 10 giây gộp thành một lần chạy.'}>
          {(id) => (
            <select id={id} value={on} onChange={(e) => { const next = e.target.value; set(next === 'created' ? { on: next, watch: [] } : { on: next }) }}>
              {WHEN.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          )}
        </Field>
      )}
      {cfg.tableId && on !== 'created' && (
        <fieldset className="wf-set wf-f">
          <legend>Theo dõi cột</legend>
          {table.isPending ? <small className="wf-hint" role="status">Đang tải cột của bảng…</small> : (
            <>
              <div className="wf-watch">
                {live.map((c) => <Check key={c.id} label={c.name} checked={watch.includes(c.id)} onChange={(v) => set({ watch: (v ? [...watch, c.id] : watch.filter((w) => w !== c.id)).filter((w) => live.some((x) => x.id === w)) })} />)}
              </div>
              {watch.length === 0 && <small className="wf-hint">Không chọn cột nào là theo dõi mọi cột.</small>}
              {on === 'both' && <small className="wf-hint">Theo dõi cột chỉ áp cho dòng sửa; dòng mới luôn chạy.</small>}
              {gone > 0 && <small className="form-error" role="status">{gone === watch.length ? 'Mọi cột theo dõi đã bị xoá nên quy trình sẽ không chạy khi sửa dòng. Hãy chọn lại cột.' : `${gone} cột theo dõi đã bị xoá, bỏ qua.`}</small>}
            </>
          )}
        </fieldset>
      )}
      {cfg.tableId && (
        <div className="wf-f wf-filter">
          <span className="wf-lbl">Lọc dòng</span>
          {table.isPending ? <small className="wf-hint" role="status">Đang tải cột của bảng…</small> : (
            <FilterPopover columns={cols} members={[]} filters={draft} viewName="" embedded note={`Điều kiện chưa điền giá trị thì chưa được lưu. Không lọc là mọi ${on === 'created' ? 'dòng mới' : on === 'updated' ? 'dòng sửa (có cột theo dõi đổi)' : 'dòng mới và dòng sửa'} đều chạy. Bộ lọc xét giá trị hiện tại của dòng.`}
              onChange={(next) => { setDraft(next); set({ filters: next.filter(filterReady) }) }} />
          )}
        </div>
      )}
      {convert && (
        <div className="wf-f">
          {convert.count > 0 && <button type="button" className="btn-text" onClick={convert.run}>{`Đổi sang biến theo cột (${convert.count} chỗ)`}</button>}
          {convert.unresolved.length > 0 && <small className="wf-hint" role="status">{`${convert.unresolved.length} tên cột không đổi được (trùng tên hoặc đã xoá): ${convert.unresolved.join(', ')}.`}</small>}
          <small className="wf-hint">Biến theo tên cột sẽ hỏng khi đổi tên cột; biến theo cột (cols) thì không.</small>
        </div>
      )}
      <small className="wf-hint">Dòng do chính workflow này ghi không kích hoạt lại nó. Tối đa 60 lần chạy mỗi giờ, tính chung cho dòng mới và dòng sửa.</small>
    </>
  )
}

const MATCH: Array<[string, string]> = [['any', 'Mọi tin'], ['keywords', 'Có từ khoá'], ['regex', 'Khớp biểu thức']]

export function ChannelForm({ cfg, set, spaceId, workflowId }: FormProps) {
  const { channels, pending, error } = useSpaceChannels(spaceId)
  const channelId: string = cfg.channelId ?? ''
  const ch = channels.find((c) => c.id === channelId)
  const targets = useChannelTargets(workflowId, channelId)
  const roomList = targets.data?.rooms ?? []
  const match = cfg.match ?? { mode: 'any', value: '' }
  const badRegex = match.mode === 'regex' && match.value !== '' && (() => { try { new RegExp(match.value, 'iu'); return false } catch { return true } })()
  return (
    <>
      <Field label="Kênh" hint={error != null ? 'Không tải được danh sách kênh.' : pending ? 'Đang tải danh sách kênh…' : undefined}>
        {(id) => (
          <select id={id} value={channelId} onChange={(e) => set({ channelId: e.target.value, roomId: null })}>
            <option value="">Chọn kênh</option>
            {channelId && !ch && !pending && <option value={channelId}>Kênh bạn không xem được hoặc không còn</option>}
            {channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
      </Field>
      {channelId && (
        <Field label="Phòng" hint={targets.error != null ? 'Không tải được danh sách phòng của kênh này (kênh bạn không xem được hoặc không còn).' : targets.isPending ? 'Đang tải danh sách phòng…' : 'Phòng gộp các nhóm của nhiều kênh. Chọn Mọi phòng để nhận tin ở mọi nơi của kênh.'}>
          {(id) => (
            <select id={id} value={cfg.roomId ?? ''} onChange={(e) => set({ roomId: e.target.value || null })}>
              <option value="">Mọi phòng</option>
              {cfg.roomId && !targets.isPending && !roomList.some((r) => r.id === cfg.roomId) && <option value={cfg.roomId}>Phòng đã chọn</option>}
              {roomList.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          )}
        </Field>
      )}
      <Field label="Kiểu khớp">
        {(id) => <select id={id} value={match.mode} onChange={(e) => set({ match: { mode: e.target.value, value: e.target.value === 'any' ? '' : match.value } })}>{MATCH.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
      </Field>
      {match.mode !== 'any' && (
        <Field label={match.mode === 'regex' ? 'Biểu thức' : 'Từ khoá'} hint={match.mode === 'regex' ? 'Không phân biệt hoa thường, tối đa 300 ký tự.' : 'Nhiều từ khoá cách nhau bằng dấu phẩy; không phân biệt hoa thường và dấu.'}>
          {(id) => <input id={id} className={match.mode === 'regex' ? 'wf-mono' : undefined} value={match.value} maxLength={300} onChange={(e) => set({ match: { mode: match.mode, value: e.target.value } })} />}
        </Field>
      )}
      {badRegex && <small className="form-error" role="alert">Biểu thức chưa hợp lệ, tin sẽ không khớp.</small>}
      <label className="wf-chk"><input type="checkbox" checked={cfg.guestsOnly ?? true} onChange={(e) => set({ guestsOnly: e.target.checked })} /><span>Chỉ tin của khách</span></label>
      <small className="wf-hint">Bot của kênh vẫn trả lời như cũ</small>
      <small className="wf-hint">Tối đa 60 lần chạy mỗi giờ cho workflow này.</small>
    </>
  )
}

/** NC25b màn 8: Email tới. Hộp thư luôn là Gmail của người bật; cần ít nhất một điều kiện (configIssue). */
export function MailTriggerForm({ cfg, set }: FormProps) {
  const from: string = cfg.from ?? '', subject: string = cfg.subject ?? '', label: string = cfg.label ?? ''
  // Cùng luật với kiểm đồ: điều kiện chỉ gồm ký tự bị làm sạch (ngoặc, dấu nháy, OR…) coi như chưa đặt.
  const none = !cleanMailTerm(from) && !cleanMailTerm(subject) && !cleanMailTerm(label)
  const unusable = none ? null : mailTermUnusable({ from, subject, label })
  return (
    <>
      <div className="wf-f"><span className="wf-lbl">Hộp thư</span><span className="wf-static">Gmail của người bật</span></div>
      <Field label="Người gửi chứa" hint="Một phần địa chỉ hay tên người gửi, ví dụ @nhacungcap.vn.">
        {(id) => <input id={id} value={from} maxLength={200} placeholder="@nhacungcap.vn" onChange={(e) => set({ from: e.target.value })} />}
      </Field>
      <Field label="Tiêu đề chứa">{(id) => <input id={id} value={subject} maxLength={200} placeholder="Hoá đơn" onChange={(e) => set({ subject: e.target.value })} />}</Field>
      <Field label="Nhãn" hint="Tên nhãn trong Gmail, để trống là mọi nhãn.">{(id) => <input id={id} value={label} maxLength={100} onChange={(e) => set({ label: e.target.value })} />}</Field>
      {none && <small className="form-error" role="alert">Cần ít nhất một điều kiện: người gửi, tiêu đề hoặc nhãn.</small>}
      {unusable && <small className="form-error" role="alert">Ô {unusable} chỉ có ký tự không dùng được (ngoặc, dấu nháy, dấu hai chấm, OR…).</small>}
      <small className="wf-hint">Quét 5 phút một lần, chỉ thư đến từ lúc bật. Thư của người bật, thư tự động và thư do quy trình gửi không kích hoạt. Tối đa 20 thư mỗi lượt, 60 lần chạy mỗi giờ, 5 lần mỗi giờ cho cùng một người gửi.</small>
      <small className="wf-hint">Nội dung thư là dữ liệu ngoài: thao tác ghi phía sau phải có bước Chờ duyệt. Nội dung thư khớp nằm trong lịch sử chạy, mọi thành viên space xem được.</small>
    </>
  )
}

export function FormTriggerForm({ cfg, set, trigger, workflowId, usedKeys }: FormProps) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [fresh, setFresh] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // Link chỉ hiện khi workflow đang bật (formUrl có giá trị); link vừa đổi hiện ngay khi đã bật.
  const url = trigger.formUrl ? fresh ?? trigger.formUrl : null
  const rotate = async () => {
    setBusy(true); setErr(null)
    try {
      const r = await rpc.workflows.rotateForm({ id: workflowId })
      setFresh(r.formUrl)
      await qc.invalidateQueries({ queryKey: ['workflow', workflowId] })
    } catch (e) { setErr(errText(e, 'Không đổi được link.')) } finally { setBusy(false) }
  }
  return (
    <>
      <Field label="Tiêu đề biểu mẫu">{(id) => <input id={id} value={cfg.title ?? ''} maxLength={120} onChange={(e) => set({ title: e.target.value })} />}</Field>
      <Field label="Giới thiệu">{(id) => <textarea id={id} rows={3} value={cfg.intro ?? ''} maxLength={1000} onChange={(e) => set({ intro: e.target.value })} />}</Field>
      <FieldsEditor legend="Trường của biểu mẫu" addLabel="Thêm trường" kind={FORM_FIELDS} fields={cfg.fields ?? []} usedKeys={usedKeys} onChange={(fields) => set({ fields })} />
      <Field label="Lời cảm ơn">{(id) => <textarea id={id} rows={2} value={cfg.thanks ?? ''} maxLength={500} onChange={(e) => set({ thanks: e.target.value })} />}</Field>
      <div className="wf-f"><span className="wf-lbl">Link biểu mẫu</span>
        {url ? (
          <>
            <CopyLine text={url} label="link biểu mẫu" />
            <div className="wf-acts">
              <ConfirmAction label="Đổi link" disabled={busy} question="Link cũ sẽ ngừng dùng được ngay; ai đang giữ link cũ sẽ không mở được biểu mẫu." confirmLabel="Đổi link" onConfirm={() => void rotate()} />
              <a className="btn-text" href={url} target="_blank" rel="noopener noreferrer">Xem trước</a>
            </div>
            <small className="wf-hint">Đổi link thì link cũ không còn dùng được.</small>
          </>
        ) : <p className="wf-note">Bật workflow để có link biểu mẫu.</p>}
        {err && <small className="form-error" role="alert">{err}</small>}
      </div>
    </>
  )
}
