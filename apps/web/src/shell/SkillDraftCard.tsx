import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { SkillDraftT, TeachStepT } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { navigate } from '../lib/route.ts'
import { useThreadAccess } from './ThreadAccess.tsx'

export interface TeachCard {
  kind: 'teach'; id: string; sessionId: string; botId: string; userName: string; steps: number
  state: 'recording' | 'drafting' | 'draft' | 'trial' | 'saved' | 'discarded'; since: string; expiresAt?: string
  label?: string; name?: string; description?: string; error?: string; reason?: string; dropped?: number
  trialRunId?: string; trialStatus?: string; skillId?: string
}

type Sec = 'when' | 'inputs' | 'secrets' | 'steps' | 'check' | 'approval'

/** Tô {{khoá}} trong câu bước. */
function withVars(text: string): ReactNode {
  // biome-ignore lint/suspicious/noArrayIndexKey: các đoạn cắt từ một câu cố định
  return text.split(/(\{\{\s*[^}\s]+\s*\}\})/g).map((p, i) => (/^\{\{/.test(p) ? <span key={i} className="sk-var">{p}</span> : <Fragment key={i}>{p}</Fragment>))
}

function Section({ id, title, count, open, onToggle, children }: { id: string; title: string; count?: number; open: boolean; onToggle(): void; children: ReactNode }) {
  return (
    <div className="sk-sec">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle}><Icon name="chevron" />{title}{count !== undefined && <span className="sk-cnt num">{count}</span>}</button>
      {open && <div className="sk-body" id={id}>{children}</div>}
    </div>
  )
}

/** Thẻ bản nháp skill trong chat (bản vẽ 2F màn 2): xem, sửa, chạy thử, lưu hoặc bỏ. */
export function SkillDraftCard({ card, botName, botMascot }: { card: TeachCard; botName: string; botMascot: string }) {
  const rpc = useRpc()
  const { readOnly } = useThreadAccess()
  const ready = card.state === 'draft' || card.state === 'trial'
  // Thẻ 'recording' cũng hỏi lại: runtime khởi động lại giữa lúc dạy thì thẻ không được cập nhật.
  const t = useQuery({ queryKey: ['teach', card.sessionId, card.state, card.trialStatus ?? ''], queryFn: () => rpc.teach.get({ sessionId: card.sessionId }), enabled: ready || card.state === 'recording', retry: false })
  const [edit, setEdit] = useState<SkillDraftT | null>(null)
  const [editing, setEditing] = useState(false)
  const [open, setOpen] = useState<ReadonlySet<Sec>>(new Set(['inputs', 'secrets', 'steps']))
  const [inputs, setInputs] = useState<Record<string, string>>({})
  const server = t.data?.draft ?? null
  useEffect(() => { if (server && !edit) setEdit(server) }, [server, edit])
  const d = edit ?? server
  const trial = useMutation({ mutationFn: () => rpc.teach.trial({ sessionId: card.sessionId, inputs }) })
  const save = useMutation({ mutationFn: () => rpc.teach.save({ sessionId: card.sessionId, draft: d! }) })
  const discard = useMutation({ mutationFn: () => rpc.teach.discard({ sessionId: card.sessionId }) })
  const toggle = (k: Sec) => setOpen((o) => { const n = new Set(o); if (!n.delete(k)) n.add(k); return n })
  const isOpen = (k: Sec) => editing || open.has(k)
  const set = (patch: Partial<SkillDraftT>) => setEdit((x) => (x ? { ...x, ...patch } : x))

  const who = card.userName
  const gone = card.state === 'recording' && t.data?.state === 'discarded'
  if (card.state === 'recording' && !gone) return <p className="sk-line"><Icon name="teach" /><span>{who} đang dạy {botName} · <span className="num">{card.steps}</span> bước đã ghi</span></p>
  if (card.state === 'drafting') return <p className="sk-line"><Icon name="teach" /><span>{who} đã dạy {botName} <span className="num">{card.steps}</span> bước · {botName} đang soạn bản nháp…</span></p>
  if (card.state === 'discarded' || gone) return <p className="sk-line"><Icon name="x" /><span>{gone ? 'Phiên dạy đã dừng giữa chừng, không có bản nháp' : 'Đã bỏ bản nháp skill'}</span></p>
  if (card.state === 'saved') return <p className="sk-line"><Icon name="check" /><span>Đã lưu skill <span className="sk-mono">{card.name}</span> · {botName} dùng được từ lượt sau</span></p>

  const tried = !!card.trialRunId
  const running = card.trialStatus === 'running' || trial.isPending
  const ok = card.trialStatus === 'completed'
  const steps: TeachStepT[] = t.data?.steps ?? []
  const frameOf = (n?: number) => (n ? steps[n - 1]?.frameFileId : undefined)
  const dirty = !!edit && !!server && JSON.stringify(edit) !== JSON.stringify(server)
  const filled = (d?.inputs ?? []).every((x) => inputs[x.key]?.trim())
  const err = (trial.error ?? save.error ?? discard.error) as Error | null
  const area = (label: string, value: string, on: (v: string) => void) => (
    <label className="sk-edit">{label}<textarea rows={2} value={value} onChange={(e) => on(e.target.value)} /></label>
  )
  return (
    <>
      <p className="sk-line"><Icon name="teach" /><span>{who} đã dạy {botName} <span className="num">{card.steps}</span> bước · {d ? `${botName} soạn xong bản nháp` : `${botName} chưa soạn được bản nháp`}</span></p>
      <article className="sk-card" aria-labelledby={`sk-${card.id}`}>
        <div className="sk-head">
          <span className="sk-kicker"><Mascot id={botMascot} size={20} />Bản nháp skill · chưa lưu</span>
          {editing && d ? (<>
            <label className="sk-edit">Tên<input value={d.name} onChange={(e) => set({ name: e.target.value })} /></label>
            <label className="sk-edit">Mô tả<textarea rows={2} value={d.description} onChange={(e) => set({ description: e.target.value })} /></label>
          </>) : (<>
            <h2 id={`sk-${card.id}`}>{d?.name ?? card.name ?? 'Chưa có bản nháp'}</h2>
            {d ? <p>{d.description}</p> : t.data?.error ? <p className="form-error">{t.data.error}</p> : !t.data && <p>Đang tải bản nháp…</p>}
          </>)}
        </div>
        {d && (<>
          <Section id={`sk-${card.id}-when`} title="Khi nào dùng" open={isOpen('when')} onToggle={() => toggle('when')}>
            {editing ? area('Khi nào dùng', d.whenToUse, (v) => set({ whenToUse: v })) : <p>{d.whenToUse}</p>}
          </Section>
          <Section id={`sk-${card.id}-in`} title="Đầu vào" count={d.inputs.length} open={isOpen('inputs')} onToggle={() => toggle('inputs')}>
            {d.inputs.length ? (
              <table className="sk-table"><thead><tr><th>Khoá</th><th>Nhãn</th><th>Ví dụ lúc dạy</th></tr></thead>
                <tbody>{d.inputs.map((x, i) => (
                  <tr key={x.key}><td className="sk-var">{x.key}</td>
                    <td>{editing ? <input aria-label={`Nhãn ${x.key}`} value={x.label} onChange={(e) => set({ inputs: d.inputs.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)) })} /> : x.label}</td>
                    <td className="num">{x.example}</td></tr>
                ))}</tbody></table>
            ) : <p>Không cần đầu vào.</p>}
          </Section>
          <Section id={`sk-${card.id}-sec`} title="Bí mật" count={d.secrets.length} open={isOpen('secrets')} onToggle={() => toggle('secrets')}>
            {d.secrets.length ? d.secrets.map((s) => (
              <p key={s.label} className="sk-secret"><Icon name="lock" />{s.label}: {s.how === 'fill_secret' ? <>điền bằng <span className="sk-mono">fill_secret{s.secretName ? ` ${s.secretName}` : ''}</span></> : <>nhờ người nhập bằng <span className="sk-mono">request_takeover</span></>}</p>
            )) : <p>Không có bước bí mật.</p>}
          </Section>
          <Section id={`sk-${card.id}-st`} title="Các bước" count={d.steps.length} open={isOpen('steps')} onToggle={() => toggle('steps')}>
            <ol className="sk-steps">{d.steps.map((s, i) => {
              const f = frameOf(s.fromStep)
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: bước định danh theo vị trí, sửa tại chỗ
                <li key={i}>
                  <i className="num">{i + 1}</i>
                  {editing
                    ? <textarea aria-label={`Bước ${i + 1}`} rows={2} value={s.text} onChange={(e) => set({ steps: d.steps.map((y, j) => (j === i ? { ...y, text: e.target.value } : y)) })} />
                    : <span>{withVars(s.text)}{s.tool && <span className="sk-tool">{s.tool}</span>}</span>}
                  {f ? <img src={`/api/files/${f}`} alt="" /> : <span />}
                </li>
              )
            })}</ol>
          </Section>
          <Section id={`sk-${card.id}-ck`} title="Kiểm tra và đầu ra" open={isOpen('check')} onToggle={() => toggle('check')}>
            {editing ? <>{area('Kiểm tra', d.check, (v) => set({ check: v }))}{area('Đầu ra', d.output, (v) => set({ output: v }))}</>
              : <><p><b>Kiểm tra:</b> {d.check}</p><p><b>Đầu ra:</b> {d.output}</p></>}
          </Section>
          <Section id={`sk-${card.id}-ap`} title="Cần duyệt và khi lỗi" open={isOpen('approval')} onToggle={() => toggle('approval')}>
            {editing ? <>{area('Cần duyệt', d.approval, (v) => set({ approval: v }))}{area('Khi lỗi', d.onError, (v) => set({ onError: v }))}</>
              : <><p><b>Cần duyệt:</b> {d.approval}</p><p><b>Khi lỗi:</b> {d.onError}</p></>}
          </Section>
          {!readOnly && <section className="sk-trial" aria-labelledby={`sk-${card.id}-tr`}>
            <h3 id={`sk-${card.id}-tr`}>Chạy thử với dữ liệu khác</h3>
            {d.inputs.length ? (
              <div className="sk-fields">{d.inputs.map((x) => (
                <label key={x.key}>{x.label}<input value={inputs[x.key] ?? ''} placeholder={`Ví dụ: ${x.example}`} onChange={(e) => setInputs((v) => ({ ...v, [x.key]: e.target.value }))} /></label>
              ))}</div>
            ) : <p className="sk-note">Skill này không cần đầu vào.</p>}
            {dirty && <p className="sk-note">Chạy thử dùng bản nháp gốc; phần bạn sửa được dùng khi lưu.</p>}
            {tried && (
              <div className={`sk-result${ok ? ' ok' : running ? '' : ' bad'}`}>
                <Icon name={ok ? 'check' : running ? 'play' : 'warn'} />
                <span>{running ? `${botName} đang chạy thử…` : ok ? `Chạy thử xong · kết quả ở tin của ${botName} bên dưới` : `Chạy thử lỗi · xem tin của ${botName} bên dưới`}</span>
                {!running && <button type="button" className="sk-link" onClick={() => navigate(`/app/${card.botId}/replay`)}>Xem lại phiên</button>}
              </div>
            )}
          </section>}
        </>)}
        {readOnly ? <p className="muted small">Chờ {who} chạy thử, lưu hoặc bỏ bản nháp.</p> : <div className="sk-acts">
          {d && (tried ? (<>
            <button type="button" className="btn-primary" disabled={save.isPending || running} onClick={() => save.mutate()}>Lưu skill</button>
            <button type="button" className="ghost" disabled={running || !filled} onClick={() => trial.mutate()}><Icon name="play" />Chạy thử lại</button>
          </>) : (<>
            <button type="button" className="btn-primary" disabled={running || !filled} onClick={() => trial.mutate()}><Icon name="play" />Chạy thử</button>
            <button type="button" className="ghost" disabled>Lưu skill</button>
          </>))}
          {d && <button type="button" className="ghost" aria-pressed={editing} onClick={() => setEditing(!editing)}>{editing ? 'Xong' : 'Sửa'}</button>}
          {d && !tried && <span className="sk-hint">Lưu được sau một lần chạy thử, hoặc <button type="button" className="sk-link" disabled={save.isPending} onClick={() => save.mutate()}>Lưu không chạy thử</button></span>}
          <button type="button" className="ghost sk-danger" disabled={discard.isPending} onClick={() => discard.mutate()}>Bỏ</button>
        </div>}
        {err && <p className="form-error sk-err" role="alert">{err.message}</p>}
      </article>
    </>
  )
}
