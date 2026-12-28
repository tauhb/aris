import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { type Rpc, useRpc } from '../lib/rpc.ts'
import { SKILL_SOURCE_LABEL } from '../lib/skills.ts'

export type Skill = Awaited<ReturnType<Rpc['skills']['list']>>[number]
export type SpaceItem = Awaited<ReturnType<Rpc['spaces']['list']>>[number]
export interface Draft { name: string; description: string; body: string; allSpaces: boolean; spaceIds: string[] }

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Phạm vi một dòng: "Tất cả space" hoặc tên các space theo thứ tự danh sách space. */
export function scopeText(s: { allSpaces: boolean; spaceIds: string[] }, spaces: SpaceItem[]): string {
  if (s.allSpaces) return 'Tất cả space'
  return spaces.filter((x) => s.spaceIds.includes(x.id)).map((x) => x.name).join(', ') || 'Chưa chọn space'
}

/** Lỗi nhập trước khi gọi máy chủ; null là nhập được. */
export function draftError(d: Draft): { field: 'name' | 'description' | 'body' | 'scope'; text: string } | null {
  const n = d.name.trim()
  if (!n) return { field: 'name', text: 'Đặt tên cho skill.' }
  if (!NAME.test(n) || n.length > 64) return { field: 'name', text: 'Tên chỉ gồm chữ thường, số và dấu gạch ngang, tối đa 64 ký tự.' }
  if (!d.description.trim()) return { field: 'description', text: 'Viết một dòng mô tả để bot biết khi nào dùng skill.' }
  if (!d.body.trim()) return { field: 'body', text: 'Nội dung skill chưa có gì.' }
  if (!d.allSpaces && d.spaceIds.length === 0) return { field: 'scope', text: 'Chọn ít nhất một space.' }
  return null
}

const two = (n: number) => String(n).padStart(2, '0')
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()
const when = (d: Date, now = new Date()) => (sameDay(d, now) ? `hôm nay ${two(d.getHours())}:${two(d.getMinutes())}` : `${two(d.getDate())}/${two(d.getMonth() + 1)}`)

/** Dòng phụ dưới tên skill ở trình soạn: nguồn đậm, ngày tạo, lần cập nhật. */
export function savedLine(k: Skill): string {
  const c = new Date(k.createdAt), u = new Date(k.updatedAt)
  const made = `${k.source === 'bot' ? 'bot lưu' : k.source === 'github' ? 'lấy về' : k.source === 'taught' ? 'dạy' : 'tạo'} ${when(c)}`
  return u.getTime() - c.getTime() > 60_000 ? `${made}, cập nhật ${when(u)}` : made
}

/** "Có hiệu lực ở": Tất cả space của bạn / Chọn space + tích từng space; câu nhạt về bot tự chọn skill. */
export function ScopeField({ spaces, value, onChange, error }: {
  spaces: SpaceItem[]; value: { allSpaces: boolean; spaceIds: string[] }
  onChange: (v: { allSpaces: boolean; spaceIds: string[] }) => void; error?: string | null
}) {
  const uid = useId()
  const tick = (id: string, on: boolean) => onChange({ allSpaces: false, spaceIds: on ? [...value.spaceIds, id] : value.spaceIds.filter((x) => x !== id) })
  return (
    <fieldset className="ske-scope">
      <legend>Có hiệu lực ở</legend>
      <div className="ske-scope-row">
        <span className="ske-modes">
          <label><input type="radio" name={`${uid}-mode`} checked={value.allSpaces} onChange={() => onChange({ ...value, allSpaces: true })} />Tất cả space của bạn</label>
          <label><input type="radio" name={`${uid}-mode`} checked={!value.allSpaces} onChange={() => onChange({ ...value, allSpaces: false })} />Chọn space</label>
        </span>
        <span className="ske-spaces">
          {spaces.map((s) => (
            <label key={s.id}><input type="checkbox" disabled={value.allSpaces} checked={!value.allSpaces && value.spaceIds.includes(s.id)} onChange={(e) => tick(s.id, e.target.checked)} />{s.name}</label>
          ))}
        </span>
      </div>
      <p className="ske-note">Mọi bot của bạn trong phạm vi này tự chọn dùng skill khi hợp việc.</p>
      {error && <p className="form-error small" role="alert">{error}</p>}
    </fieldset>
  )
}

/** Tên, Mô tả, Nội dung, Có hiệu lực ở: dùng chung cho Skill mới, Sửa skill và xem trước GitHub. */
export function SkillFields({ draft, set, spaces, error, hint = false }: {
  draft: Draft; set: (d: Draft) => void; spaces: SpaceItem[]
  error: { field: string; text: string } | null; hint?: boolean
}) {
  const uid = useId()
  const err = (f: string) => (error?.field === f ? error.text : null)
  return (
    <>
      <div className="ske-field">
        <label htmlFor={`${uid}-n`}>Tên</label>
        <input id={`${uid}-n`} className="mono" value={draft.name} maxLength={64} spellCheck={false} autoComplete="off" aria-invalid={!!err('name')}
          onChange={(e) => set({ ...draft, name: e.target.value })} />
        {hint && <p className="ske-hint">Chữ thường, số và dấu gạch ngang. Gõ /{draft.name.trim() || 'tên-skill'} để gọi.</p>}
        {err('name') && <p className="form-error small" role="alert">{err('name')}</p>}
      </div>
      <div className="ske-field">
        <label htmlFor={`${uid}-d`}>Mô tả <span className="ske-sub">· bot đọc dòng này để biết khi nào dùng skill</span></label>
        <input id={`${uid}-d`} value={draft.description} maxLength={300} aria-invalid={!!err('description')} onChange={(e) => set({ ...draft, description: e.target.value })} />
        {err('description') && <p className="form-error small" role="alert">{err('description')}</p>}
      </div>
      <div className="ske-field">
        <label htmlFor={`${uid}-b`}>Nội dung</label>
        <textarea id={`${uid}-b`} className="mono" value={draft.body} maxLength={20_000} spellCheck={false} aria-invalid={!!err('body')} onChange={(e) => set({ ...draft, body: e.target.value })} />
        {err('body') && <p className="form-error small" role="alert">{err('body')}</p>}
      </div>
      <ScopeField spaces={spaces} value={draft} onChange={(v) => set({ ...draft, ...v })} error={err('scope')} />
    </>
  )
}

/** Phạm vi mặc định của skill mới: space cá nhân, không có thì space đầu. */
export const defaultScope = (spaces: SpaceItem[]) => ({ allSpaces: false, spaceIds: [(spaces.find((s) => s.isPersonal) ?? spaces[0])?.id].filter((x): x is string => !!x) })

const errOf = (e: unknown) => (e as Error | null)?.message || 'Không lưu được, thử lại sau.'

/** Skill mới (bản vẽ dt-skill-moi) và Sửa skill (sua-skill): không có khối gán bot, bot tự chọn skill trong phạm vi. */
/** `seed` (NC23a, từ menu Thêm trên tin): nháp điền sẵn cho skill mới, phạm vi mặc định là space của bot đó và gán cho bot đó. */
export function SkillEditor({ skill, spaces, onDone, draft: seed }: { skill: Skill | null; spaces: SpaceItem[]; onDone: () => void; draft?: { name: string; description: string; body: string; botId: string } }) {
  const rpc = useRpc()
  const botRow = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}), enabled: !!seed && !skill, select: (l) => l.find((b) => b.id === seed?.botId) })
  const full = useQuery({ queryKey: ['skill', skill?.id], queryFn: () => rpc.skills.get({ id: skill!.id }), enabled: !!skill })
  const [draft, setDraft] = useState<Draft | null>(() => (skill ? null : { name: seed?.name ?? '', description: seed?.description ?? '', body: seed?.body ?? '', ...defaultScope(spaces) }))
  // Nháp từ tin: phạm vi mặc định là space của bot, một lần khi danh sách bot về.
  const scoped = useRef(false)
  useEffect(() => {
    if (!seed || skill || scoped.current || !botRow.data) return
    scoped.current = true
    setDraft((d) => (d ? { ...d, allSpaces: false, spaceIds: [botRow.data!.spaceId] } : d))
  }, [seed, skill, botRow.data])
  useEffect(() => {
    if (skill && full.data && !draft) setDraft({ name: skill.name, description: skill.description, body: full.data.body, allSpaces: skill.allSpaces, spaceIds: skill.spaceIds })
  }, [skill, full.data, draft])
  const [local, setLocal] = useState<ReturnType<typeof draftError>>(null)
  const save = useMutation({
    mutationFn: async (d: Draft) => {
      const v = { name: d.name.trim(), description: d.description.trim(), body: d.body, allSpaces: d.allSpaces, spaceIds: d.allSpaces ? [] : d.spaceIds }
      if (!skill) return rpc.skills.create(seed && botRow.data && (v.allSpaces || v.spaceIds.includes(botRow.data.spaceId)) ? { ...v, botIds: [seed.botId] } : v)
      return rpc.skills.update({ id: skill.id, ...v })
    },
    onSuccess: onDone,
  })
  const archive = useMutation({ mutationFn: () => rpc.skills.archive({ id: skill!.id }), onSuccess: onDone })
  function submit() {
    if (!draft) return
    const e = draftError(draft); setLocal(e)
    if (!e) save.mutate(draft)
  }
  const conflict = (save.error as { code?: string } | null)?.code === 'CONFLICT'
  const error = local ?? (conflict ? { field: 'name', text: errOf(save.error) } : null)
  const failed = save.error && !conflict ? errOf(save.error) : archive.error ? errOf(archive.error) : null
  return (
    <section className="cmp ske" aria-label={skill ? `Sửa skill ${skill.name}` : 'Skill mới'}>
      <div className="ske-top">
        <button type="button" className="icon-btn" aria-label="Về danh sách skill" onClick={onDone}><Icon name="back" /></button>
        <div className="ske-title">
          {skill ? <h2 className="mono">{skill.name}</h2> : <h2>Skill mới</h2>}
          {skill && <p className="ske-sub-line"><b>{SKILL_SOURCE_LABEL[skill.source]}</b> · {savedLine(skill)}</p>}
        </div>
        {!skill && <button type="button" className="btn-primary ske-top-save" disabled={save.isPending} onClick={submit}>Lưu</button>}
      </div>
      {draft ? <SkillFields draft={draft} set={setDraft} spaces={spaces} error={error} hint={!skill} /> : <p className="sum">{full.error ? errOf(full.error) : 'Đang mở skill…'}</p>}
      {seed && !skill && botRow.data && <p className="ske-note">{`Gán cho bot ${botRow.data.name}. Đổi phạm vi ở trên nếu muốn khác.`}</p>}
      {failed && <p className="form-error" role="alert">{failed}</p>}
      <div className="ske-foot">
        {skill && <button type="button" className="ske-archive" disabled={archive.isPending} onClick={() => archive.mutate()}><Icon name="box" />Lưu trữ</button>}
        <button type="button" className="ske-cancel" onClick={onDone}>Huỷ</button>
        <button type="button" className={`btn-primary${skill ? '' : ' ske-foot-save'}`} disabled={!draft || save.isPending} onClick={submit}>{skill ? 'Lưu thay đổi' : 'Lưu skill'}</button>
      </div>
    </section>
  )
}
