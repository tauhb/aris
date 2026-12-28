import '../styles/bot-caps.css'
import { useEffect, useRef, useState } from 'react'
import type { BotListItem } from '@aris/contracts'
import type { z } from 'zod'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { usePopover } from '../lib/usePopover.ts'
import type { GroupT } from './Sidebar.tsx'

type BotT = z.infer<typeof BotListItem>
type MemberT = GroupT['members'][number]
const MIN = 2
const MAX = 10

/** Chạy một thao tác, giữ lỗi để hiện ngay dưới phần vừa làm. Trả true khi xong. */
function useAction() {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<void>) => {
    setError(null); setBusy(true)
    try { await fn(); return true } catch (e) { setError((e as Error).message); return false } finally { setBusy(false) }
  }
  return { error, busy, run, clear: () => setError(null) }
}

/** Một dòng thành viên: linh vật, tên (mở chat riêng), nhãn, công tắc Tự trả lời, menu Đặt làm bot chính / Gỡ khỏi nhóm, câu hỏi lại khi gỡ. */
function MemberRow({ m, isMain, canRemove, onMain, onAutoReply, onRemove, onOpenBot }: {
  m: MemberT; isMain: boolean; canRemove: boolean
  onMain: () => Promise<void>; onAutoReply: (on: boolean) => Promise<void>; onRemove: () => Promise<void>; onOpenBot: () => void
}) {
  const pop = usePopover()
  const [asking, setAsking] = useState(false)
  const act = useAction()
  const menuRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const removeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (asking) removeRef.current?.focus() }, [asking])
  /** Mũi tên đi giữa các mục như menu "+"; Esc đóng menu và trả tiêu điểm về nút mở. */
  const onMenuKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') { triggerRef.current?.focus(); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role=menuitem]:not([aria-disabled=true])') ?? [])]
    if (!items.length) return
    const at = items.indexOf(document.activeElement as HTMLElement)
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }
  useEffect(() => { if (pop.open) menuRef.current?.querySelector<HTMLElement>('[role=menuitem]:not([aria-disabled=true])')?.focus() }, [pop.open])
  const tag = isMain ? 'Bot chính' : !m.usable ? 'Không nhận việc' : ''
  return (
    <li className="gs-member" aria-label={m.name}>
      <div className="gs-row">
        <span className={m.usable ? 'gs-mascot' : 'gs-mascot off'}><Mascot id={m.mascot} size={26} /></span>
        <button type="button" className="gs-name" onClick={onOpenBot}>{m.name}</button>
        {tag && <span className="gs-tag">{tag}</span>}
        <button type="button" role="switch" className="bc-switch" aria-checked={m.autoReply} aria-label={`${m.name} tự trả lời`} title="Tự trả lời khi không ai gọi"
          disabled={act.busy} onClick={() => void act.run(() => onAutoReply(!m.autoReply))} />
        <div className="gs-menu-wrap" ref={pop.ref}>
          <button type="button" className="icon-btn" ref={triggerRef} aria-label={`Tuỳ chọn ${m.name}`} aria-haspopup="menu" aria-expanded={pop.open}
            onClick={() => { act.clear(); pop.setOpen(!pop.open) }}><Icon name="more" /></button>
          {pop.open && (
            <div className="gs-menu" role="menu" aria-label={`Tuỳ chọn ${m.name}`} ref={menuRef} onKeyDown={onMenuKey}>
              <button type="button" role="menuitem" aria-disabled={isMain || undefined}
                onClick={() => { if (isMain) return; pop.setOpen(false); triggerRef.current?.focus(); void act.run(onMain) }}>Đặt làm bot chính</button>
              <button type="button" role="menuitem" className="danger" aria-disabled={!canRemove || undefined}
                onClick={() => { if (!canRemove) return; pop.setOpen(false); setAsking(true) }}>Gỡ khỏi nhóm</button>
              {!canRemove && <p className="gs-menu-note">Nhóm cần ít nhất {MIN} bot</p>}
            </div>
          )}
        </div>
      </div>
      {asking && (
        <div className="gs-confirm">
          <span>Gỡ {m.name} khỏi nhóm? {m.name} dừng việc đang làm trong nhóm.</span>
          <span className="gs-confirm-acts">
            <button type="button" className="gs-neg" ref={removeRef} disabled={act.busy} onClick={async () => { if (await act.run(onRemove)) setAsking(false) }}>Gỡ</button>
            <button type="button" className="btn-text" onClick={() => { setAsking(false); act.clear(); triggerRef.current?.focus() }}>Huỷ</button>
          </span>
        </div>
      )}
      {act.error && <p className="form-error gs-err" role="alert">{act.error}</p>}
    </li>
  )
}

/** Cột phải Cài đặt nhóm (bản vẽ màn 5): tên nhóm, thành viên, thêm bot, lưu trữ nhóm. */
export function GroupSettings({ group, spaceBots, onRename, onMain, onAutoReply, onAdd, onRemove, onArchive, onOpenBot, onClose }: {
  group: GroupT; spaceBots: BotT[]
  onRename: (name: string) => Promise<void>; onMain: (botId: string) => Promise<void>; onAutoReply: (botId: string, on: boolean) => Promise<void>
  onAdd: (botIds: string[]) => Promise<void>; onRemove: (botId: string) => Promise<void>
  onArchive: () => Promise<void>; onOpenBot: (botId: string) => void; onClose: () => void
}) {
  // Tên nhóm: sửa tại chỗ, Enter hay rời ô thì lưu, Esc bỏ; rỗng thì về tên cũ.
  const [name, setName] = useState(group.name)
  const nameRef = useRef<HTMLInputElement>(null)
  const skipBlur = useRef(false)
  const rename = useAction()
  useEffect(() => { if (document.activeElement !== nameRef.current) setName(group.name) }, [group.name])
  const saveName = () => {
    if (skipBlur.current) { skipBlur.current = false; return }
    const v = name.trim()
    if (!v || v === group.name) { setName(group.name); return }
    setName(v)
    void rename.run(() => onRename(v))
  }

  // Thêm bot: bot cùng space, chưa ở nhóm, không chạy bằng CLI. Danh sách bot đã bỏ bot lưu trữ.
  const [adding, setAdding] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const add = useAction()
  const full = group.members.length >= MAX
  const room = MAX - group.members.length
  const candidates = spaceBots.filter((b) => b.spaceId === group.spaceId && b.engine !== 'agent' && !group.members.some((m) => m.botId === b.id))
  useEffect(() => { if (full) setAdding(false) }, [full])

  const [askArchive, setAskArchive] = useState(false)
  const archive = useAction()

  return (
    <aside className="panel group-settings" aria-label="Cài đặt nhóm">
      <div className="gs">
        <div className="gs-head"><h2>Cài đặt nhóm</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
        <div className="gs-field">
          <label htmlFor={`gs-name-${group.id}`}>Tên nhóm</label>
          <input id={`gs-name-${group.id}`} ref={nameRef} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onBlur={saveName}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
              if (e.key === 'Escape') { e.preventDefault(); skipBlur.current = true; setName(group.name); rename.clear(); e.currentTarget.blur() }
            }} />
          {rename.error && <p className="form-error gs-err" role="alert">{rename.error}</p>}
        </div>
        <div className="gs-members">
          <div className="gs-label">Thành viên<span>{group.members.length} bot</span><span className="gs-col" aria-hidden="true">Tự trả lời</span></div>
          <ul className="gs-list">
            {group.members.map((m) => (
              <MemberRow key={m.botId} m={m} isMain={m.botId === group.mainBotId} canRemove={group.members.length > MIN}
                onMain={() => onMain(m.botId)} onAutoReply={(on) => onAutoReply(m.botId, on)} onRemove={() => onRemove(m.botId)} onOpenBot={() => onOpenBot(m.botId)} />
            ))}
          </ul>
          {adding ? (
            <div className="gs-add">
              {candidates.length ? (
                <div className="ng-list">
                  {candidates.map((b) => {
                    const on = picked.includes(b.id)
                    return (
                      <label key={b.id} className="ng-pick">
                        <input type="checkbox" aria-label={b.name} checked={on} disabled={!on && picked.length >= room}
                          onChange={() => setPicked((p) => (on ? p.filter((x) => x !== b.id) : [...p, b.id]))} />
                        <Mascot id={b.mascot} size={26} /><span className="ng-name">{b.name}</span>
                      </label>
                    )
                  })}
                </div>
              ) : <p className="gs-note">Space này không còn bot nào thêm được.</p>}
              <span className="gs-confirm-acts">
                {candidates.length > 0 && <button type="button" className="btn-soft" disabled={!picked.length || add.busy}
                  onClick={async () => { if (await add.run(() => onAdd(picked))) { setAdding(false); setPicked([]) } }}>Thêm</button>}
                <button type="button" className="btn-text" onClick={() => { setAdding(false); setPicked([]); add.clear() }}>Huỷ</button>
              </span>
            </div>
          ) : (
            <button type="button" className="btn-soft gs-add-btn" disabled={full} onClick={() => setAdding(true)}><Icon name="plus" />Thêm bot</button>
          )}
          {add.error && <p className="form-error gs-err" role="alert">{add.error}</p>}
          {!group.helperReady && <p className="gs-note">Chưa có Model phụ nên bot chính trả lời mọi tin không gọi ai. Quản trị công ty chọn Model phụ ở trang Quản trị.</p>}
          <p className="gs-note">Tắt Tự trả lời thì bot chỉ lên tiếng khi được @. Bot chính trả lời khi chưa chọn được bot phù hợp. Bot chạy bằng CLI trên máy chưa vào được nhóm.</p>
        </div>
        {group.canManage && (
          <div className="gs-foot">
            {askArchive ? <>
              <span className="gs-ask">Lưu trữ nhóm {group.name}? Mọi bot dừng việc trong nhóm. Tin nhắn vẫn được giữ.</span>
              <span className="gs-confirm-acts">
                <button type="button" className="gs-neg" disabled={archive.busy} onClick={() => void archive.run(onArchive)}>Lưu trữ</button>
                <button type="button" className="btn-text" onClick={() => { setAskArchive(false); archive.clear() }}>Huỷ</button>
              </span>
            </> : <>
              <button type="button" className="gs-archive" onClick={() => setAskArchive(true)}>Lưu trữ nhóm</button>
              <span className="gs-note">Chỉ người tạo nhóm và quản trị space thấy mục này.</span>
            </>}
            {archive.error && <p className="form-error gs-err" role="alert">{archive.error}</p>}
          </div>
        )}
      </div>
    </aside>
  )
}
