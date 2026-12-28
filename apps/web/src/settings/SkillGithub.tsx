import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { type Draft, defaultScope, draftError, SkillFields, type SpaceItem } from './SkillEditor.tsx'

const errOf = (e: unknown) => (e as Error | null)?.message || 'Không tải được từ GitHub. Thử lại sau.'

/**
 * Lấy skill từ GitHub (bản vẽ github, github-loi): dán đường dẫn, Lấy, xem trước sửa được rồi Lưu skill.
 * Lỗi đường dẫn: viền đỏ, câu của máy chủ và khối "Đường dẫn dùng được".
 */
export function SkillGithub({ spaces, onDone }: { spaces: SpaceItem[]; onDone: () => void }) {
  const rpc = useRpc()
  const [url, setUrl] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [src, setSrc] = useState<{ sourceUrl: string; note?: string } | null>(null)
  const [local, setLocal] = useState<ReturnType<typeof draftError>>(null)
  const preview = useMutation({
    mutationFn: (u: string) => rpc.skills.githubPreview({ url: u }),
    onSuccess: (r) => { setDraft({ name: r.name, description: r.description, body: r.body, ...defaultScope(spaces) }); setSrc({ sourceUrl: r.sourceUrl, note: r.note }); setLocal(null) },
    onError: () => { setDraft(null); setSrc(null) },
  })
  const save = useMutation({
    mutationFn: (d: Draft) => rpc.skills.create({
      name: d.name.trim(), description: d.description.trim(), body: d.body, allSpaces: d.allSpaces, spaceIds: d.allSpaces ? [] : d.spaceIds,
      source: 'github', sourceUrl: src!.sourceUrl,
    }),
    onSuccess: onDone,
  })
  function fetchIt() { const u = url.trim(); if (u && !preview.isPending) preview.mutate(u) }
  function submit() { if (!draft) return; const e = draftError(draft); setLocal(e); if (!e) save.mutate(draft) }
  const bad = !!preview.error
  const conflict = (save.error as { code?: string } | null)?.code === 'CONFLICT'
  const error = local ?? (conflict ? { field: 'name', text: errOf(save.error) } : null)
  return (
    <section className="cmp ske" aria-label="Lấy skill từ GitHub">
      <div className="ske-top">
        <button type="button" className="icon-btn" aria-label="Về danh sách skill" onClick={onDone}><Icon name="back" /></button>
        <div className="ske-title">
          <h2>Lấy skill từ GitHub</h2>
          <p className="ske-sub-line">Dán đường dẫn tới thư mục chứa SKILL.md, hoặc tới chính tệp đó, trên GitHub công khai. aris chỉ đọc chữ, không chạy mã.</p>
        </div>
      </div>
      <div className="skg-url">
        <label className={`skg-input${bad ? ' bad' : ''}`}>
          <Icon name="git" />
          <input className="mono" aria-label="Đường dẫn GitHub" aria-invalid={bad} value={url} placeholder="https://github.com/…/tree/main/skill-name" spellCheck={false}
            onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); fetchIt() } }} />
        </label>
        <button type="button" className="cmp-btn skg-get" disabled={!url.trim() || preview.isPending} onClick={fetchIt}>{preview.isPending ? 'Đang lấy…' : 'Lấy'}</button>
      </div>
      {bad && (
        <>
          <p className="skg-err" role="alert"><Icon name="warn" />{errOf(preview.error)}</p>
          <div className="skg-help">
            <b>Đường dẫn dùng được</b>
            <code>github.com/owner/repo/tree/main/skill-name</code>
            <code>github.com/owner/repo/blob/main/skill-name/SKILL.md</code>
            <span>Kho riêng tư và trang khác GitHub chưa lấy được.</span>
          </div>
        </>
      )}
      {draft && (
        <>
          <h3 className="skl-h">Xem trước, sửa được trước khi lưu</h3>
          <SkillFields draft={draft} set={setDraft} spaces={spaces} error={error} />
          {src?.note && <p className="skg-note"><Icon name="file" />{src.note}</p>}
          {save.error && !conflict && <p className="form-error" role="alert">{errOf(save.error)}</p>}
          <div className="ske-foot">
            <button type="button" className="ske-cancel" onClick={onDone}>Huỷ</button>
            <button type="button" className="btn-primary" disabled={save.isPending} onClick={submit}>Lưu skill</button>
          </div>
        </>
      )}
    </section>
  )
}
