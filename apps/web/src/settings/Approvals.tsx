import { type ReactNode, useEffect, useRef, useState } from 'react'
import { ApprovalDelegate } from './ApprovalDelegate.tsx'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ApprovalMode, RULE_TOOLS, toolLabel } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { fmtAgo } from '../lib/time.ts'
import { PanelSec } from '../shell/PanelSec.tsx'
import { DecisionLog } from './DecisionLog.tsx'

type Mode = ApprovalMode
type Rule = Awaited<ReturnType<Rpc['approvals']['rules']['list']>>['rules'][number]
const ORDER: Record<Mode, number> = { ask: 3, risky: 2, auto: 1, never: 0 }
export const MODE_LABEL: Record<Mode, string> = { ask: 'Hỏi', risky: 'Chỉ việc rủi ro', auto: 'Tự động', never: 'Không hỏi' }
/** Tên chế độ thật: mức chặt hơn giữa bot và tối thiểu của space. */
export const effectiveLabel = (v: { mode: Mode; spaceMin: Mode }) => MODE_LABEL[ORDER[v.spaceMin] > ORDER[v.mode] ? v.spaceMin : v.mode]
const BOT_MODES: Array<[Mode, string]> = [
  ['ask', 'Mọi thao tác ghi đều chờ bạn duyệt: chạy lệnh, ghi tệp, bấm trên trang, điền bí mật.'],
  ['risky', 'Việc trong máy của bot thì làm luôn, kể cả sửa và xoá tệp. Gửi ra ngoài, bấm trên trang web, xoá dữ liệu bảng, dùng bí mật, đổi lịch hay cài đặt bot thì hỏi, kèm lý do.'],
  ['auto', 'Một model kiểm từng thao tác. Việc nằm rõ trong yêu cầu thì làm luôn, còn lại thì hỏi.'],
  ['never', 'Làm luôn, trừ danh sách chặn và các trường hợp luôn hỏi.'],
]
const SPACE_MODES: Array<[Mode, string, string]> = [
  ['ask', 'Hỏi', 'Mọi bot phải hỏi trước mọi thao tác ghi.'],
  ['risky', 'Chỉ việc rủi ro', 'Bot được chọn Hỏi hoặc Chỉ việc rủi ro.'],
  ['auto', 'Tự động', 'Bot được chọn Hỏi, Chỉ việc rủi ro hoặc Tự động.'],
  ['never', 'Không giới hạn', 'Mỗi bot tự chọn, kể cả Không hỏi.'],
]
const ALWAYS = 'Luôn hỏi khi đổi tên, model, chỉ dẫn của bot, và mọi thao tác ghi sau khi đọc nội dung từ web.'

function Modes({ name, label, value, items, onPick }: { name: string; label: string; value: Mode; items: Array<{ mode: Mode; title: string; text: string; locked: boolean }>; onPick(m: Mode): void }) {
  return (
    <div className="apm-modes" role="radiogroup" aria-label={label}>
      {items.map((o) => (
        <label key={o.mode} className={`apm-mode${o.locked ? ' locked' : ''}`}>
          <span className="t"><input type="radio" name={name} aria-label={o.title} aria-describedby={`${name}-${o.mode}`} checked={value === o.mode} disabled={o.locked} onChange={() => onPick(o.mode)} />{o.title}</span>
          <p id={`${name}-${o.mode}`}>{o.text}</p>
        </label>
      ))}
    </div>
  )
}

/** Bảng luật cho phép/chặn: tên dễ đọc của tool kèm tên gốc, thêm và xoá được. */
function Rules({ label, rules, meId, canEdit, spaceTag, defaultEffect, onAdd, onRemove, pending, error }: {
  label: string; rules: Rule[]; meId?: string; canEdit: boolean; spaceTag?: boolean; defaultEffect: 'allow' | 'block'
  onAdd(r: { effect: 'allow' | 'block'; tool: string; pattern?: string }): Promise<unknown>; onRemove(id: string): void; pending: boolean; error: unknown
}) {
  const [effect, setEffect] = useState(defaultEffect)
  const [tool, setTool] = useState(defaultEffect === 'block' ? '*' : 'shell')
  const [pattern, setPattern] = useState('')
  const who = (r: Rule) => `${spaceTag && r.scope === 'space' ? 'Space · ' : ''}${r.createdBy === meId ? 'Bạn' : r.createdByName} · ${fmtAgo(new Date(r.createdAt))}`
  return (
    <div className="apm-list">
      <table aria-label={label}>
        <thead><tr className="apm-row head"><th>Loại</th><th>Tool</th><th>Mẫu</th><th>Ai tạo</th><th><span className="visually-hidden">Xoá</span></th></tr></thead>
        <tbody>{rules.map((r) => (
          <tr className="apm-row" key={r.id}>
            <td className={`apm-eff${r.effect === 'block' ? ' blk' : ''}`}><i />{r.effect === 'block' ? 'Chặn' : 'Cho phép'}</td>
            <td className="apm-tool">{toolLabel(r.tool)}{r.tool !== '*' && <small className="mono">{r.tool}</small>}</td>
            <td className={r.patternLabel ? 'apm-pat' : 'mono apm-pat'} title={r.patternLabel ? r.pattern ?? undefined : undefined}>{r.patternLabel ?? (r.pattern || <span className="faint">mọi thao tác</span>)}</td>
            <td className="apm-by">{who(r)}</td>
            <td className="apm-x">{r.canRemove && <button type="button" className="icon-btn" aria-label={`Xoá luật ${toolLabel(r.tool)} ${r.patternLabel ?? r.pattern ?? ''}`.trim()} onClick={() => onRemove(r.id)}><Icon name="x" /></button>}</td>
          </tr>
        ))}</tbody>
      </table>
      {rules.length === 0 && <p className="apm-empty">Chưa có luật nào.</p>}
      {canEdit && (
        <form className="apm-add" onSubmit={(e) => { e.preventDefault(); void onAdd({ effect, tool, pattern: pattern.trim() || undefined }).then(() => setPattern('')) }}>
          <select aria-label="Loại luật" value={effect} onChange={(e) => setEffect(e.target.value as 'allow' | 'block')}>
            <option value="allow">Cho phép</option><option value="block">Chặn</option>
          </select>
          <select aria-label="Tool" value={tool} onChange={(e) => setTool(e.target.value)}>
            {RULE_TOOLS.map((t) => <option key={t} value={t}>{t === '*' ? toolLabel(t) : `${toolLabel(t)} · ${t}`}</option>)}
          </select>
          <input aria-label="Mẫu" placeholder={tool === 'shell' ? 'Mẫu, ví dụ git status*' : 'Mẫu (để trống là mọi thao tác)'} value={pattern} maxLength={2000} spellCheck={false} onChange={(e) => setPattern(e.target.value)} />
          <button type="submit" className="cmp-btn sm" disabled={pending}>Thêm luật</button>
        </form>
      )}
      {!!error && <p className="form-error apm-err" role="alert">{(error as Error).message}</p>}
    </div>
  )
}

function useRules(target: { botId: string } | { spaceId: string }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const key = ['approval-rules', target]
  const list = useQuery({ queryKey: key, queryFn: () => rpc.approvals.rules.list(target) })
  const done = () => qc.invalidateQueries({ queryKey: ['approval-rules'] })
  const add = useMutation({ mutationFn: (r: { effect: 'allow' | 'block'; tool: string; pattern?: string }) => rpc.approvals.rules.add({ ...target, ...r }), onSuccess: done })
  const remove = useMutation({ mutationFn: (id: string) => rpc.approvals.rules.remove({ id }), onSuccess: done })
  return { list, add, remove, error: add.error ?? remove.error, pending: add.isPending || remove.isPending }
}

/** Luật của bot trong ngăn hẹp: mỗi luật một dòng, form thêm chỉ hiện khi cần. */
function BotRules({ bot, meId }: { bot: { id: string; name: string }; meId?: string }) {
  const rules = useRules({ botId: bot.id })
  const [adding, setAdding] = useState(false)
  const [effect, setEffect] = useState<'allow' | 'block'>('allow')
  const [tool, setTool] = useState('shell')
  const [pattern, setPattern] = useState('')
  const list = rules.list.data?.rules ?? []
  const canEdit = !!rules.list.data?.canEdit
  const who = (r: Rule) => `${r.scope === 'space' ? 'Space · ' : ''}${r.createdBy === meId ? 'Bạn' : r.createdByName} · ${fmtAgo(new Date(r.createdAt))}`
  return (
    <div className="apb-rules">
      <div className="apb-rules-h"><span id={`apb-rules-${bot.id}`}>Cho phép và chặn</span>{canEdit && <button type="button" aria-expanded={adding} onClick={() => setAdding(!adding)}>Thêm luật</button>}</div>
      <p className="apb-hint">Luật chặn thắng luật cho phép.</p>
      {list.length > 0
        ? <ul className="apb-list" aria-labelledby={`apb-rules-${bot.id}`}>{list.map((r) => (
          <li key={r.id}>
            <span className="t">
              <span className="l"><span className={r.effect === 'block' ? 'no' : 'ok'}>{r.effect === 'block' ? 'Chặn' : 'Cho phép'}</span>{toolLabel(r.tool)}{r.patternLabel ? <b title={r.pattern ?? undefined}>{r.patternLabel}</b> : r.pattern ? <code>{r.pattern}</code> : <span className="faint">mọi thao tác</span>}</span>
              <span className="by">{who(r)}</span>
            </span>
            {r.canRemove && <button type="button" className="icon-btn" aria-label={`Xoá luật ${toolLabel(r.tool)} ${r.patternLabel ?? r.pattern ?? ''}`.trim()} onClick={() => rules.remove.mutate(r.id)}><Icon name="x" /></button>}
          </li>
        ))}</ul>
        : <p className="apb-hint">Chưa có luật nào.</p>}
      {adding && canEdit && (
        <form className="apb-add" onSubmit={(e) => {
          e.preventDefault()
          void rules.add.mutateAsync({ effect, tool, pattern: pattern.trim() || undefined }).then(() => { setPattern(''); setAdding(false) })
        }}>
          <select aria-label="Loại luật" value={effect} onChange={(e) => setEffect(e.target.value as 'allow' | 'block')}>
            <option value="allow">Cho phép</option><option value="block">Chặn</option>
          </select>
          <select aria-label="Tool" value={tool} onChange={(e) => setTool(e.target.value)}>
            {RULE_TOOLS.map((t) => <option key={t} value={t}>{t === '*' ? toolLabel(t) : `${toolLabel(t)} · ${t}`}</option>)}
          </select>
          <input aria-label="Mẫu" placeholder={tool === 'shell' ? 'Mẫu, ví dụ git status*' : 'Mẫu (để trống là mọi thao tác)'} value={pattern} maxLength={2000} spellCheck={false} onChange={(e) => setPattern(e.target.value)} />
          <button type="submit" className="cmp-btn sm" disabled={rules.pending}>Thêm luật</button>
        </form>
      )}
      {!!rules.error && <p className="form-error" role="alert">{(rules.error as Error).message}</p>}
    </div>
  )
}

/** Khối "Duyệt thao tác" trong tab Cài đặt của ngăn bot (bản vẽ 3G); icon khiên trên header mở và cuộn tới đây. */
export function BotApprovalsSection({ bot, openTick = 0 }: { bot: { id: string; name: string }; openTick?: number }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const apv = useQuery({ queryKey: ['approvals', bot.id], queryFn: () => rpc.approvals.get({ botId: bot.id }) })
  const set = useMutation({ mutationFn: (mode: Mode) => rpc.approvals.setMode({ botId: bot.id, mode }), onSuccess: () => qc.invalidateQueries({ queryKey: ['approvals', bot.id] }) })
  const anchor = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!openTick) return
    const id = requestAnimationFrame(() => anchor.current?.scrollIntoView?.({ block: 'start' }))
    return () => cancelAnimationFrame(id)
  }, [openTick])
  const v = apv.data
  if (!v) return null
  const value = set.isPending && set.variables ? set.variables : v.mode
  const locked = BOT_MODES.filter(([m]) => ORDER[m] < ORDER[v.spaceMin]).map(([m]) => MODE_LABEL[m])
  return (
    <div className="apb-anchor" ref={anchor}>
      <PanelSec title="Duyệt thao tác" defaultOpen={false} openTick={openTick} meta={effectiveLabel(v)}>
        <div className="apb">
          <div className="apb-modes" role="radiogroup" aria-label={`Chế độ duyệt của ${bot.name}`}>
            {BOT_MODES.map(([mode, text]) => {
              const off = !v.canEdit || ORDER[mode] < ORDER[v.spaceMin]
              const desc = `apb-${bot.id}-${mode}`
              return (
                <label key={mode} className={`apb-mode${off ? ' locked' : ''}`}>
                  <input type="radio" name={`apb-${bot.id}`} aria-label={MODE_LABEL[mode]} aria-describedby={desc} checked={value === mode} disabled={off} onChange={() => set.mutate(mode)} />
                  <b>{MODE_LABEL[mode]}</b>
                  <p id={desc}>{text}</p>
                </label>
              )
            })}
          </div>
          <p className="apb-note"><Icon name="warn" /><span>
            {locked.length > 0 && <>Space {v.spaceName} đặt tối thiểu là <b>{MODE_LABEL[v.spaceMin]}</b>, nên không chọn được {locked.join(', ')}. </>}
            {!v.canEdit && 'Chỉ chủ bot hoặc quản trị space đổi được. '}{ALWAYS}
          </span></p>
          {set.error && <p className="form-error" role="alert">{(set.error as Error).message}</p>}
          <BotRules bot={bot} meId={me.data?.user.id} />
        </div>
      </PanelSec>
    </div>
  )
}

function SpaceBody({ spaceId, picker }: { spaceId: string; picker: ReactNode }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const pol = useQuery({ queryKey: ['approval-space', spaceId], queryFn: () => rpc.approvals.space.get({ spaceId }) })
  const rules = useRules({ spaceId })
  const set = useMutation({
    mutationFn: (minMode: Mode) => rpc.approvals.space.set({ spaceId, minMode }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['approval-space', spaceId] }); void qc.invalidateQueries({ queryKey: ['approvals'] }) },
  })
  const v = pol.data
  if (!v) return pol.isPending ? <p className="kn-empty">Đang tải…</p> : null
  return (<>
    <header className="apm-head"><h2>Duyệt · {v.spaceName}</h2><p className="sum">Áp cho mọi bot trong space. Chỉ owner và admin đổi được.</p></header>
    {picker}
    <section className="apm-sec" aria-labelledby="aps-mode">
      <h3 id="aps-mode">Chế độ tối thiểu</h3>
      <p className="sum">Bot không được đặt lỏng hơn mức này.</p>
      <Modes name="apm-space" label="Chế độ tối thiểu" value={set.isPending && set.variables ? set.variables : v.minMode} onPick={(m) => set.mutate(m)}
        items={SPACE_MODES.map(([mode, title, text]) => ({ mode, title, text, locked: !v.canManage }))} />
      {set.error && <p className="form-error" role="alert">{(set.error as Error).message}</p>}
    </section>
    <section className="apm-sec" aria-labelledby="aps-rules">
      <h3 id="aps-rules">Luật cho cả space</h3>
      <p className="sum">Áp cho mọi bot. Bot không gỡ được luật chặn của space.</p>
      <Rules label="Luật của space" rules={rules.list.data?.rules ?? []} meId={me.data?.user.id} canEdit={!!rules.list.data?.canEdit} defaultEffect="block"
        onAdd={(r) => rules.add.mutateAsync(r)} onRemove={(id) => rules.remove.mutate(id)} pending={rules.pending} error={rules.error} />
    </section>
    <ApprovalDelegate spaceId={spaceId} />
    <DecisionLog spaceId={spaceId} />
  </>)
}

/** Cài đặt → Duyệt (bản vẽ 3B màn 3): chế độ tối thiểu, luật của space và nhật ký quyết định (NC3). */
export function Approvals() {
  const rpc = useRpc()
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const [spaceId, setSpaceId] = useState<string | null>(null)
  const sid = spaceId ?? spaces.data?.[0]?.id ?? null
  const picker = (spaces.data?.length ?? 0) > 1 && (
    <div className="field apm-space"><label htmlFor="apm-space">Space</label>
      <select id="apm-space" value={sid ?? ''} onChange={(e) => setSpaceId(e.target.value)}>
        {spaces.data!.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select></div>
  )
  return <section className="apm">{spaces.isPending && <p className="kn-empty">Đang tải…</p>}{sid && <SpaceBody key={sid} spaceId={sid} picker={picker} />}</section>
}
