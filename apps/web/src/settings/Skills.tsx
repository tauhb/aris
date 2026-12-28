import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useIntent } from '../lib/intent.ts'
import { replaceRoute, skillsPath } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { clearSkillParam, useSettingsValue } from '../lib/settings-param.ts'
import { SKILL_SOURCE_LABEL } from '../lib/skills.ts'
import { PageTop } from '../pages/PageFrame.tsx'
import { type Skill, SkillEditor, scopeText, type SpaceItem } from './SkillEditor.tsx'
import { SkillGithub } from './SkillGithub.tsx'

type View = { kind: 'list' } | { kind: 'new'; seed?: { name: string; description: string; body: string; botId: string } } | { kind: 'github' } | { kind: 'edit'; id: string }

/** dd/mm theo giờ máy. */
const dm = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`
const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')

/** Bộ Office (bản vẽ office): bảy skill có sẵn, bấm một dòng xem nội dung; chỉ xem, không sửa, không lưu trữ. */
function OfficeSet({ open, setOpen, onBack }: { open: string | null; setOpen: (n: string | null) => void; onBack?: () => void }) {
  const rpc = useRpc()
  const list = useQuery({ queryKey: ['skills', 'builtin'], queryFn: () => rpc.skills.builtin({}) })
  const cur = list.data?.find((k) => k.name === open)
  return (
    <section className="cmp ske" aria-label="Bộ Office">
      <div className="ske-top">
        {onBack && <button type="button" className="icon-btn" aria-label="Về danh sách skill" onClick={onBack}><Icon name="back" /></button>}
        <div className="ske-title">
          <h2>Bộ Office</h2>
          <p className="ske-sub-line"><b>Có sẵn</b> · Mọi bot dùng được ở mọi space · aris cập nhật, bạn chỉ xem được</p>
        </div>
      </div>
      <div className="sko-list">
        {list.data?.map((k) => (
          <button key={k.name} type="button" className={`sko-row${k.name === open ? ' on' : ''}`} aria-expanded={k.name === open}
            onClick={() => setOpen(k.name === open ? null : k.name)}>
            <span className="sko-name mono">{k.name}</span><span className="sko-desc">{k.description}</span><Icon name="down" />
          </button>
        ))}
      </div>
      {cur && <section className="sko-body" aria-label={`Nội dung ${cur.name}`}><pre>{`---\nname: ${cur.name}\ndescription: ${cur.description}\n---\n${cur.body}`}</pre></section>}
      <p className="ske-note">Muốn bot làm khác đi, tạo skill riêng của bạn rồi gọi bằng /tên-skill trong ô nhắn.</p>
    </section>
  )
}

/** Mục "Của tôi" của trang Skills và Kết nối (GĐ 7 P1, bản vẽ Skills): skill của bạn kèm nguồn và phạm vi; Lấy từ GitHub, Skill mới ở thanh trên. */
export function MySkills() {
  const rpc = useRpc(); const qc = useQueryClient()
  const spacesQ = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const all = useQuery({ queryKey: ['skills'], queryFn: () => rpc.skills.list({}) })
  const builtin = useQuery({ queryKey: ['skills', 'builtin'], queryFn: () => rpc.skills.builtin({}) })
  const spaces: SpaceItem[] = spacesQ.data ?? []
  const [view, setView] = useState<View>({ kind: 'list' })
  const [q, setQ] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const afterPromo = () => { setNote(null); void qc.invalidateQueries({ queryKey: ['skills'] }) }
  const propose = useMutation({ mutationFn: (id: string) => rpc.skills.propose({ id }), onSuccess: afterPromo, onError: (e) => setNote(errText(e)) })
  const clone = useMutation({ mutationFn: (skillId: string) => rpc.plugins.cloneSkill({ skillId }), onSuccess: (r) => { afterPromo(); setView({ kind: 'edit', id: r.id }) }, onError: (e) => setNote(errText(e)) })
  const withdraw = useMutation({ mutationFn: (id: string) => rpc.skills.withdraw({ id }), onSuccess: afterPromo, onError: (e) => setNote(errText(e)) })
  // Chip `/tên` hay dòng "Đã lưu skill" mở thẳng một skill (?skill=tên); skill có sẵn thì sang mục Có sẵn, giữ ?skill=.
  const want = useSettingsValue('skill')
  useEffect(() => {
    if (!want || !all.data || !builtin.data) return
    const mine = all.data.find((k) => k.name === want)
    if (mine) { setView({ kind: 'edit', id: mine.id }); clearSkillParam() }
    else if (builtin.data.some((k) => k.name === want)) replaceRoute(`${skillsPath('builtin')}?skill=${encodeURIComponent(want)}`)
    else clearSkillParam()
  }, [want, all.data, builtin.data])
  useIntent('new-skill', (i) => setView({ kind: 'new', ...(i.draft ? { seed: i.draft } : {}) }), true)
  const back = () => { setView({ kind: 'list' }); void qc.invalidateQueries({ queryKey: ['skills'] }) }
  const top = (
    <PageTop title="Skills của tôi" back={skillsPath()}>
      {view.kind === 'list' && (<>
        <button type="button" className="ghost" onClick={() => setView({ kind: 'github' })}><Icon name="git" />Lấy từ GitHub</button>
        <button type="button" className="btn-primary" onClick={() => setView({ kind: 'new' })}><Icon name="plus" />Skill mới</button>
      </>)}
    </PageTop>
  )
  if (view.kind === 'new' || view.kind === 'edit') {
    const skill = view.kind === 'edit' ? (all.data?.find((k) => k.id === view.id) ?? null) : null
    if (view.kind === 'edit' && !skill) return top
    return <>{top}<div className="pg-body"><SkillEditor key={skill?.id ?? 'new'} skill={skill} spaces={spaces} onDone={back} draft={view.kind === 'new' ? view.seed : undefined} /></div></>
  }
  if (view.kind === 'github') return <>{top}<div className="pg-body"><SkillGithub spaces={spaces} onDone={back} /></div></>
  const f = q.trim().toLowerCase()
  const hit = (k: { name: string; description: string }) => !f || k.name.includes(f) || k.description.toLowerCase().includes(f)
  const mine = (all.data ?? []).filter(hit)
  return (<>
    {top}
    <section className="pg-body skl" aria-label="Skills của tôi">
      <p className="sum">Skill là cách làm bot làm theo khi gặp việc phù hợp. Bot của bạn tự chọn skill có hiệu lực ở space của nó.</p>
      <label className="skl-search"><Icon name="search" /><input type="search" aria-label="Tìm skill" placeholder="Tìm skill" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      {all.isPending && <p className="sum">Đang tải…</p>}
      {all.isError && !all.data && <p className="form-error" role="alert">{errText(all.error)}</p>}
      {all.data && mine.length === 0 && (
        <p className="sum">{f ? 'Không có skill nào khớp.' : 'Bạn chưa có skill nào. Viết một skill mới, lấy từ GitHub, hoặc để bot tự lưu cách làm khi bạn dặn.'}</p>
      )}
      {mine.length > 0 && (
        <div className="skl-card">
          {mine.map((k: Skill) => {
            const p = k.promotion
            const busy = propose.isPending || withdraw.isPending || clone.isPending
            if (k.source === 'plugin') {
              return (
                <div key={k.id} className="skl-row sk-row">
                  <span className="skl-main">
                    <span className="skl-ic"><Icon name="book" /></span>
                    <span className="skl-text">
                      <span className="skl-n mono">{k.name}</span>
                      <span className="skl-d">{k.description}</span>
                      <span className="skl-s"><b>Plugin</b> · {k.pluginName ?? 'plugin'}</span>
                    </span>
                  </span>
                  <button type="button" className="skl-act" disabled={busy} onClick={() => clone.mutate(k.id)}>Nhân bản để sửa</button>
                </div>
              )
            }
            return (
              <div key={k.id} className="skl-row sk-row">
                <button type="button" className="skl-main" aria-label={k.name} onClick={() => setView({ kind: 'edit', id: k.id })}>
                  <span className="skl-ic"><Icon name="book" /></span>
                  <span className="skl-text">
                    <span className="skl-n mono">{k.name}</span>
                    <span className="skl-d">{k.description}</span>
                    <span className="skl-s"><b>{SKILL_SOURCE_LABEL[k.source]}</b> · {scopeText(k, spaces)}</span>
                    {k.disabled && <span className="skl-off">Quản trị đã tắt</span>}
                    {!k.disabled && p?.status === 'pending' && <span className="skl-p wait"><b>Chờ duyệt</b> · <span>{`bạn gửi ${dm(p.createdAt)}`}</span>, quản trị chưa xem</span>}
                    {!k.disabled && p?.status === 'rejected' && (
                      <span className="skl-p rej"><b>Bị từ chối</b>: {p.reason ? (/[.!?]$/.test(p.reason) ? p.reason : `${p.reason}.`) : 'Không nêu lý do.'}{p.decidedByName || p.decidedAt ? ` ${[p.decidedByName, p.decidedAt ? dm(p.decidedAt) : null].filter(Boolean).join(', ')}` : ''}</span>
                    )}
                  </span>
                </button>
                {!k.disabled && p?.status === 'pending' && <button type="button" className="skl-act" disabled={busy} onClick={() => withdraw.mutate(k.id)}>Rút đề xuất</button>}
                {!k.disabled && p?.status === 'rejected' && <button type="button" className="skl-act" disabled={busy} onClick={() => propose.mutate(k.id)}>Đề xuất lại</button>}
                {!k.disabled && !p && <button type="button" className="skl-act" disabled={busy} onClick={() => propose.mutate(k.id)}>Đề xuất lên công ty</button>}
              </div>
            )
          })}
        </div>
      )}
      {note && <p className="form-error" role="alert">{note}</p>}
    </section>
  </>)
}

/** Mục "Có sẵn": bộ Office aris cập nhật, chỉ xem; ?skill= mở thẳng skill đó. */
export function BuiltinSkills() {
  const want = useSettingsValue('skill')
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => { if (want) { setOpen(want); clearSkillParam() } }, [want])
  return <><PageTop title="Có sẵn" back={skillsPath()} /><div className="pg-body"><OfficeSet open={open} setOpen={setOpen} /></div></>
}
