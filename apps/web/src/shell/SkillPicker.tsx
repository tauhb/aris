import { Fragment, useContext, useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Icon } from '../components/Icon.tsx'
import { type Rpc, RpcContext } from '../lib/rpc.ts'
import { openSkill } from '../lib/settings-param.ts'
import { SKILL_SOURCE_LABEL } from '../lib/skills.ts'

export type BotSkill = Awaited<ReturnType<Rpc['skills']['forBot']>>[number]


/** Cùng khuôn `/tên` dsh nhận ở tin người (đầu tin hoặc sau khoảng trắng, hết bằng khoảng trắng hoặc cuối tin). */
const GESTURE = /(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g

const cache = new Map<string, BotSkill[]>()

/**
 * Skill bot đang thấy (`skills.forBot`). Gọi lại mỗi lần `active` bật hay đổi bot, trả ngay bản đã có trong lúc chờ.
 * Không có RpcContext (test dựng riêng ô nhắn) thì không có skill: bảng chọn không mở.
 */
export function useBotSkills(botId: string | null | undefined, active: boolean, nonce = 0): BotSkill[] | null {
  const rpc = useContext(RpcContext)
  const [, bump] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce đổi (bot vừa lưu skill) thì tải lại
  useEffect(() => {
    if (!active || !botId || !rpc?.skills?.forBot) return
    let live = true
    rpc.skills.forBot({ botId }).then((xs) => { cache.set(botId, xs); if (live) bump((n) => n + 1) }).catch(() => {})
    return () => { live = false }
  }, [rpc, botId, active, nonce])
  return botId ? (cache.get(botId) ?? null) : null
}

/** `/` đang gõ ngay trước con trỏ, ở đầu một từ: vị trí `/` và chữ lọc sau nó. */
export function slashAt(text: string, caret: number): { at: number; q: string } | null {
  let i = caret - 1
  while (i >= 0 && /[a-z0-9-]/i.test(text[i]!)) i--
  if (i < 0 || text[i] !== '/') return null
  if (i > 0 && !/\s/.test(text[i - 1]!)) return null
  return { at: i, q: text.slice(i + 1, caret) }
}

/** Tên skill có trong văn bản theo khuôn `/tên`, theo thứ tự xuất hiện. */
export function skillTokens(text: string): string[] {
  return [...new Set([...text.matchAll(GESTURE)].map((m) => m[2]!))]
}

function rank(skills: BotSkill[], q: string): BotSkill[] {
  const s = q.toLowerCase()
  const head = skills.filter((k) => k.name.startsWith(s))
  return [...head, ...skills.filter((k) => !k.name.startsWith(s) && k.name.includes(s))]
}

/**
 * Bảng chọn skill khi gõ `/` ở đầu một từ (bản vẽ skills-office S2). Lọc theo chữ gõ, ↑↓ chọn, Enter/Tab dùng, Esc đóng.
 * Chọn thì thay `/chữ-đang-gõ` bằng `/tên ` và đặt con trỏ sau đó; văn bản gửi đi giữ nguyên `/tên`.
 */
export function useSkillSlash({ botId, text, caret, apply }: {
  botId: string | null | undefined; text: string; caret: number
  apply: (text: string, caret: number) => void
}) {
  const s = slashAt(text, caret)
  const [closedAt, setClosedAt] = useState<number | null>(null)
  const [active, setActive] = useState(0)
  const want = !!s && s.at !== closedAt && !!botId
  const skills = useBotSkills(botId, want)
  const items = want && skills ? rank(skills, s!.q) : []
  const open = items.length > 0
  const cur = Math.min(active, Math.max(items.length - 1, 0))
  const q = s?.q
  // biome-ignore lint/correctness/useExhaustiveDependencies: gõ thêm chữ lọc thì về dòng đầu
  useEffect(() => { setActive(0) }, [q])
  const typing = !!s
  useEffect(() => { if (!typing) setClosedAt(null) }, [typing])

  function choose(k: BotSkill) {
    if (!s) return
    const ins = `/${k.name} `
    const rest = text.slice(caret).replace(/^ /, '')
    apply(text.slice(0, s.at) + ins + rest, s.at + ins.length)
    setActive(0)
  }
  /** true nếu phím đã được bảng chọn dùng. */
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!open) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive((cur + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length); return true }
    if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) { e.preventDefault(); choose(items[cur]!); return true }
    if (e.key === 'Escape') { e.preventDefault(); setClosedAt(s!.at); return true }
    return false
  }
  return { open, items, cur, choose, onKey, setActive }
}

/** Khung bảng chọn; `id` để textarea trỏ aria-controls / aria-activedescendant. */
export function SkillPicker({ id, botName, items, cur, onPick, onHover }: {
  id: string; botName: string; items: BotSkill[]; cur: number
  onPick: (k: BotSkill) => void; onHover: (i: number) => void
}) {
  return (
    <div className="skp">
      <div className="skp-head"><span>Skill {botName} dùng được</span><span className="skp-keys">↑↓ chọn · Enter dùng · Esc đóng</span></div>
      <div className="skp-list" role="listbox" id={id} aria-label={`Skill ${botName} dùng được`}>
        {items.map((k, i) => (
          <div key={k.name} id={`${id}-${i}`} role="option" tabIndex={-1} aria-selected={i === cur} className={`skp-opt${i === cur ? ' on' : ''}`}
            onMouseDown={(e) => { e.preventDefault(); onPick(k) }} onMouseEnter={() => onHover(i)}>
            <span className="skp-name">/{k.name}</span>
            <span className="skp-src">{SKILL_SOURCE_LABEL[k.source]}</span>
            <span className="skp-desc">{k.description}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** Id ổn định cho listbox của bảng chọn. */
export const useSkillPickerId = () => `${useId()}-skp`

/** Chip `/tên`: bấm mở skill ở trang Skills và Kết nối. */
export function SkillChip({ name, title, onRemove }: { name: string; title?: string; onRemove?: () => void }) {
  if (onRemove) {
    return (
      <span className="skill-chip" title={title}><Icon name="book" />/{name}
        <button type="button" className="icon-btn" aria-label={`Bỏ skill ${name}`} onClick={onRemove}><Icon name="x" /></button>
      </span>
    )
  }
  return <button type="button" className="skill-chip" title={title} onClick={() => openSkill(name)}><Icon name="book" />/{name}</button>
}

/** Chữ tin người: `/tên` khớp skill bot thấy hiện thành chip, còn lại giữ nguyên. */
export function SkillText({ text, skills }: { text: string; skills: BotSkill[] | null | undefined }): ReactNode {
  if (!skills?.length || !text.includes('/')) return text
  const known = new Map(skills.map((k) => [k.name, k]))
  const out: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(GESTURE)) {
    const k = known.get(m[2]!)
    if (!k) continue
    const start = m.index! + m[1]!.length
    out.push(<Fragment key={`t${last}`}>{text.slice(last, start)}</Fragment>, <SkillChip key={start} name={k.name} title={k.description} />)
    last = start + 1 + k.name.length
  }
  if (!out.length) return text
  out.push(<Fragment key={`t${last}`}>{text.slice(last)}</Fragment>)
  return out
}
