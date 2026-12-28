import { useMemo, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { type Rpc, useRpc } from '../lib/rpc.ts'
import { SKILL_SOURCE_LABEL } from '../lib/skills.ts'
import { CapsDialog } from './CapsDialog.tsx'
import type { SkillsView } from './BotSkillsEffective.tsx'

type Choice = Awaited<ReturnType<Rpc['botCaps']['skillChoices']>>['org'][number]

/** Bảng chọn Gán skill (bản vẽ B1c): tìm, nhóm Công ty và Của tôi, ô tích, lưu một lần. */
export function BotSkillPicker({ bot, assignedIds, onSaved, onClose }: { bot: { id: string; name: string; mascot?: string }; assignedIds: string[]; onSaved(v: SkillsView): void; onClose(): void }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['bot-skill-choices', bot.id], queryFn: () => rpc.botCaps.skillChoices({ botId: bot.id }), gcTime: 0 })
  const save = useMutation({ mutationFn: (skillIds: string[]) => rpc.botCaps.setSkills({ botId: bot.id, skillIds }), onSuccess: (v) => { onSaved(v); onClose() } })
  const [want, setWant] = useState<string[]>(assignedIds)
  const [find, setFind] = useState('')
  const org = q.data?.org ?? [], mine = q.data?.mine ?? []
  const byId = useMemo(() => new Map([...org, ...mine].map((c) => [c.id, c])), [org, mine])
  const has = (id: string) => want.includes(id)
  const toggle = (id: string) => setWant(has(id) ? want.filter((x) => x !== id) : [...want, id])
  const added = want.filter((id) => !assignedIds.includes(id)).map((id) => byId.get(id)?.name ?? id)
  const removed = assignedIds.filter((id) => !has(id)).map((id) => byId.get(id)?.name ?? id)
  const changed = added.length > 0 || removed.length > 0
  const needle = find.trim().toLowerCase()
  const match = (c: Choice) => !needle || c.name.toLowerCase().includes(needle) || c.description.toLowerCase().includes(needle)
  const group = (title: string, list: Choice[], sub: (c: Choice) => React.ReactNode) => {
    const rows = list.filter(match)
    if (rows.length === 0) return null
    return (
      <section className="bc-grp" key={title}><h3>{title}</h3>
        <div className="bc-list">{rows.map((c) => (
          <label key={c.id} className="bc-pick">
            <input type="checkbox" checked={has(c.id)} onChange={() => toggle(c.id)} />
            <span className="bc-pick-t"><span className="bsk-name">{c.name}</span><span className="bc-desc">{c.description}</span><span className="bsk-sub">{sub(c)}</span></span>
          </label>
        ))}</div></section>
    )
  }
  return (
    <CapsDialog title={`Gán skill cho ${bot.name}`} mascot={bot.mascot} busy={save.isPending} onClose={onClose}
      sub={mine.length > 0 ? `Skill công ty có hiệu lực với ${bot.name} và skill của bạn.` : `Skill công ty có hiệu lực với ${bot.name}.`}
      foot={<>
        <span className="bc-foot-t">Đã chọn {want.length}{added.length > 0 && ` · thêm ${added.join(', ')}`}{removed.length > 0 && ` · gỡ ${removed.join(', ')}`}</span>
        <button type="button" className="ghost plain" disabled={save.isPending} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={save.isPending || !changed} onClick={() => save.mutate(want)}>Lưu</button>
      </>}>
      <label className="bc-search"><Icon name="search" /><input type="search" placeholder="Tìm skill" aria-label="Tìm skill" value={find} onChange={(e) => setFind(e.target.value)} /></label>
      {q.isError && <p className="form-error small" role="alert">Không đọc được danh sách skill. Mở lại hộp để thử lại.</p>}
      {group('Công ty', org, (c) => c.source === 'plugin' ? <><b>Plugin</b> · {c.pluginName ?? 'plugin'}</> : <><b>Công ty</b> · {c.authorName ? `${c.scopeText} · ${c.authorName}` : c.scopeText}</>)}
      {group('Của tôi', mine, (c) => c.source === 'plugin' ? <><b>Plugin</b> · {c.pluginName ?? 'plugin'}</> : <><b>{SKILL_SOURCE_LABEL[c.source]}</b> · {c.scopeText}</>)}
      {q.isSuccess && org.length + mine.length === 0 && <p className="bc-empty">Chưa có skill nào để gán cho {bot.name}.</p>}
      {!!save.error && <p className="form-error small" role="alert">{(save.error as Error).message}</p>}
    </CapsDialog>
  )
}
