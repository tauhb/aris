import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import '../styles/settings-company.css'

/** Mục Của công ty của trang Skills (bản vẽ cd-skills-cty, cd-skills-cty-admin): chỉ xem; quản trị có nút sang trang quản trị. */
export function SkillsCompany() {
  const rpc = useRpc()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const list = useQuery({ queryKey: ['skills', 'org'], queryFn: () => rpc.skills.orgList({}) })
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const body = useQuery({ queryKey: ['skills', 'org', open], queryFn: () => rpc.skills.orgGet({ id: open! }), enabled: !!open })
  const admin = !!me.data && me.data.role !== 'member'
  const f = q.trim().toLowerCase()
  const rows = (list.data ?? []).filter((k) => !f || k.name.includes(f) || k.description.toLowerCase().includes(f))
  return (
    <div className="sc-body">
      <label className="skl-search"><Icon name="search" /><input type="search" aria-label="Tìm skill công ty" placeholder="Tìm skill công ty" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      {list.isSuccess && rows.length === 0 && <p className="sum">{f ? 'Không có skill nào khớp.' : 'Công ty chưa có skill nào có hiệu lực với bạn.'}</p>}
      {rows.length > 0 && (
        <div className="skl-card">
          {rows.map((k) => (
            <div key={k.id} className="sc-skill">
              <div className="skl-row sk-row">
                <button type="button" className="skl-main" aria-label={k.name} aria-expanded={open === k.id} onClick={() => setOpen(open === k.id ? null : k.id)}>
                  <span className="skl-ic"><Icon name="book" /></span>
                  <span className="skl-text">
                    <span className="skl-n mono">{k.name}</span>
                    <span className="skl-d">{k.description}</span>
                    <span className="skl-s">
                      <b>{k.mandatory ? <><Icon name="lock" />Bắt buộc</> : 'Công ty'}</b> · {k.scopeText}{k.authorName ? ` · tác giả ${k.authorName}` : ''}
                    </span>
                  </span>
                </button>
                {admin && <button type="button" className="skl-act" aria-label={`Sửa ${k.name} ở trang quản trị`} onClick={() => navigate('/admin/skill')}>Sửa ở trang quản trị</button>}
              </div>
              {open === k.id && (
                <section className="sko-body" aria-label={`Nội dung ${k.name}`}>
                  {body.isError ? <p className="form-error" role="alert">Không mở được skill này.</p> : <pre>{body.data ? `---\nname: ${body.data.name}\ndescription: ${body.data.description}\n---\n${body.data.body}` : ''}</pre>}
                </section>
              )}
            </div>
          ))}
        </div>
      )}
      <p className="ske-note">
        {admin
          ? 'Bạn là quản trị: sửa, tắt, đổi phạm vi skill công ty ở trang quản trị. Nhân sự chỉ xem được ở đây.'
          : 'Skill công ty chỉ xem được, quản trị sửa ở trang quản trị. Muốn đưa skill của bạn lên công ty, bấm Đề xuất lên công ty ở tab Của tôi.'}
      </p>
    </div>
  )
}
