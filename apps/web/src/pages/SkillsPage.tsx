import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type IconName, Icon } from '../components/Icon.tsx'
import { matches } from '../lib/fold.ts'
import { replaceRoute, type SkillsSection, skillsPath } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { Connections } from '../settings/Connections.tsx'
import { Plugins } from '../settings/PluginBlock.tsx'
import { BuiltinSkills, MySkills } from '../settings/Skills.tsx'
import { SkillsCompany } from '../settings/SkillsCompany.tsx'
import { ColGroup, ColHead, ColNone, ColRow, PageFrame, PageTop } from './PageFrame.tsx'

/** Năm mục theo bản vẽ Skills: [mã, tên, icon, nhóm]. */
const ITEMS: Array<[SkillsSection, string, IconName, 'Skills' | 'Kết nối']> = [
  ['mine', 'Của tôi', 'file', 'Skills'], ['company', 'Của công ty', 'admin', 'Skills'], ['builtin', 'Có sẵn', 'apps', 'Skills'],
  ['connections', 'Kết nối của tôi', 'globe', 'Kết nối'], ['plugin', 'Plugin đã cài', 'git', 'Kết nối'],
]

/** Mục "Của công ty": skill công ty chỉ xem (thân Cài đặt → Skills, tab Công ty cũ). */
function CompanySkills() {
  return <><PageTop title="Của công ty" back={skillsPath()} /><div className="pg-body skc"><SkillsCompany /></div></>
}

/**
 * Trang Skills và Kết nối (GĐ 7 P1; bản vẽ Skills): cột hai nhóm năm mục có số, nội dung dùng lại thân các màn Cài đặt › Skills và › Kết nối.
 * Chỉ hiện số đã có (không có "dùng N lần").
 */
export function SkillsPage({ section }: { section: SkillsSection | null }) {
  const rpc = useRpc()
  const phone = useMedia(MQ.phone)
  const [q, setQ] = useState('')
  const mine = useQuery({ queryKey: ['skills'], queryFn: () => rpc.skills.list({}) })
  const org = useQuery({ queryKey: ['skills', 'org'], queryFn: () => rpc.skills.orgList({}) })
  const builtin = useQuery({ queryKey: ['skills', 'builtin'], queryFn: () => rpc.skills.builtin({}) })
  const conns = useQuery({ queryKey: ['connections'], queryFn: () => rpc.connections.list({}) })
  const plugins = useQuery({ queryKey: ['plugins'], queryFn: () => rpc.plugins.list({}) })
  const count: Record<SkillsSection, number | undefined> = {
    'mine': mine.data?.length, 'company': org.data?.length, 'builtin': builtin.data?.length, 'connections': conns.data?.mine.length, plugin: plugins.data?.length,
  }
  // Chưa chọn (hay mục lạ): máy tính mở Của tôi (giữ ?skill=); điện thoại là màn danh sách ở /app/skills.
  useEffect(() => {
    if (section) return
    if (!phone) replaceRoute(`${skillsPath('mine')}${location.search}`)
    else if (location.pathname !== skillsPath()) replaceRoute(skillsPath())
  }, [section, phone])
  const shown = ITEMS.filter(([, label]) => matches(label, q))
  const group = (g: 'Skills' | 'Kết nối') => {
    const items = shown.filter((x) => x[3] === g)
    return items.length > 0 && (
      <ColGroup title={g}>{items.map(([k, label, icon]) => (
        <ColRow key={k} href={skillsPath(k)} current={section === k} lead={<Icon name={icon} />} name={label}
          end={count[k] === undefined ? undefined : <span className="n num">{count[k]}</span>} />
      ))}</ColGroup>
    )
  }
  return (
    <PageFrame label="Mục skills và kết nối" title="Skills và Kết nối" list={!section} col={<>
      <ColHead label="Tìm skill, kết nối…" value={q} onChange={setQ} />
      {group('Skills')}
      {group('Kết nối')}
      {!!q && !shown.length && <ColNone onClear={() => setQ('')} />}
    </>}>
      {section === 'mine' && <MySkills />}
      {section === 'company' && <CompanySkills />}
      {section === 'builtin' && <BuiltinSkills />}
      {section === 'connections' && <Connections />}
      {section === 'plugin' && <Plugins />}
    </PageFrame>
  )
}
