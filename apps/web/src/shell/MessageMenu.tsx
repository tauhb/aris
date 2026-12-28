import { type JSX, useEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { Message } from '@aris/contracts'
import { copyText } from '../chat/text.ts'
import { Icon } from '../components/Icon.tsx'
import { requestIntent } from '../lib/intent.ts'
import { menuArrowKeys } from '../lib/menuKeys.ts'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { useMedia } from '../lib/useMedia.ts'
import { ForkDialog } from './ForkDialog.tsx'

/** Bảng trượt từ đáy khi hẹp hơn 600 px (bản vẽ B2). CSS dùng đúng số này. */
export const SHEET_QUERY = '(max-width: 599px)'

const textOfMessage = (m: Message) => m.blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n')

/** Tên lịch việc: 60 ký tự đầu của nội dung, cắt ở ranh giới từ. */
export function routineName(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim()
  const cps = Array.from(one)
  if (cps.length <= 60) return one
  const cut = cps.slice(0, 60)
  // Ký tự thứ 61 là khoảng trắng thì 60 ký tự đầu đã trọn từ.
  if (cps[60] === ' ') return cut.join('')
  const sp = cut.lastIndexOf(' ')
  return (sp > 0 ? cut.slice(0, sp) : cut).join('').trimEnd()
}

const errOf = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

/**
 * NC23a: nút "Thêm" cuối thanh thao tác của tin. Mục theo điều kiện (spec mục 3): Rẽ nhánh (tin bot), Tạo lịch việc, Lưu thành skill, Chép link.
 * Dưới 600 px là bảng trượt từ đáy, có thêm "Sao chép".
 */
export function MessageMenu({ message, botId, botName = 'bot', canFork, canRoutine, readOnly, userTextOfRun }: {
  message: Message; botId: string; botName?: string; canFork: boolean; canRoutine: boolean; readOnly: boolean
  userTextOfRun(runId: string | null, seq: number): string
}): JSX.Element {
  const rpc = useRpc()
  const sheet = useMedia(SHEET_QUERY)
  const [open, setOpen] = useState(false)
  const [forking, setForking] = useState<{ busy: boolean; error: string | null } | null>(null)
  const [drafting, setDrafting] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const wrap = useRef<HTMLSpanElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const text = textOfMessage(message)
  // Soạn nháp skill chờ lâu: bỏ kết quả nếu menu đã đóng hay component đã gỡ.
  const alive = useRef(true)
  const menuOpen = useRef(false)
  menuOpen.current = open
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const close = (back = true) => { setOpen(false); if (back) btn.current?.focus() }

  useEffect(() => {
    if (!open) return
    const first = menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')
    first?.focus()
    const down = (e: MouseEvent) => { if (!sheet && !wrap.current?.contains(e.target as Node)) setOpen(false) }
    // Capture + stopImmediatePropagation: Esc khi menu mở chỉ đóng menu, không kích hoạt việc khác.
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); setOpen(false); btn.current?.focus() } }
    document.addEventListener('mousedown', down); document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key, true) }
  }, [open, sheet])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])

  const showFork = !readOnly && canFork && message.role === 'bot'
  const showRoutine = !readOnly && canRoutine
  const showSkill = !readOnly

  // Hộp đóng (Huỷ, Esc) trả focus về nút Thêm; focus nút trước khi mở hộp để useDialogTrap nhớ đúng chỗ.
  const openFork = () => { btn.current?.focus(); setOpen(false); setForking({ busy: false, error: null }) }
  const confirmFork = async () => {
    setForking({ busy: true, error: null })
    try {
      await rpc.threads.fork({ botId, messageId: message.id })
      // Gỡ hộp ngay (hộp trả focus về nút Thêm), rồi đưa focus vào ô nhập để người gõ hướng mới.
      flushSync(() => setForking(null))
      document.getElementById(`msg-${botId}`)?.focus()
    } catch (e) { setForking({ busy: false, error: errOf(e, 'Không rẽ nhánh được. Thử lại sau.') }) }
  }
  const routine = () => {
    const instruction = (message.role === 'user' ? text : userTextOfRun(message.runId, message.seq)) || text
    requestIntent({ kind: 'new-routine', draft: { botId, name: routineName(instruction), instruction } })
    close(false); navigate('/app/routines')
  }
  const skill = async () => {
    if (drafting) return
    setDrafting(true)
    try {
      const r = await rpc.skills.draftFromMessage({ botId, messageId: message.id })
      if (!alive.current || !menuOpen.current) return
      requestIntent({ kind: 'new-skill', draft: { ...r.draft, botId } })
      close(false); navigate('/app/skills/mine')
    } catch { if (alive.current) setToast('Không soạn được nháp skill') } finally { setDrafting(false) }
  }
  const link = () => {
    close()
    copyText(`${location.origin}/app/${botId}#msg-${message.id}`).then(() => setToast('Đã chép link'), (e) => setToast(errOf(e, 'Không chép được link')))
  }
  const copy = () => { close(); copyText(text).then(() => setToast('Đã sao chép'), (e) => setToast(errOf(e, 'Không sao chép được'))) }

  const items = (
    <>
      {showFork && <button type="button" role="menuitem" className="mm-item" onClick={openFork}><Icon name="git" />Rẽ nhánh từ đây</button>}
      {showRoutine && <button type="button" role="menuitem" className="mm-item" onClick={routine}><Icon name="clock" />Tạo lịch việc từ tin này</button>}
      {showSkill && <button type="button" role="menuitem" className={`mm-item${drafting ? ' busy' : ''}`} disabled={drafting} onClick={() => void skill()}><Icon name="file" />{drafting ? 'Đang soạn nháp skill…' : 'Lưu thành skill'}</button>}
      {(showFork || showRoutine || showSkill) && <hr className="mm-sep" />}
      <button type="button" role="menuitem" className="mm-item" onClick={link}><Icon name="link" />Chép link tới tin</button>
      {sheet && <button type="button" role="menuitem" className="mm-item" onClick={copy}><Icon name="copy" />Sao chép</button>}
    </>
  )
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') { btn.current?.focus(); setOpen(false); return }
    menuArrowKeys(e, menu.current)
  }
  return (
    <span className="mm" ref={wrap}>
      <button ref={btn} type="button" className="icon-btn" aria-label="Thêm" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}><Icon name="more" /></button>
      {open && !sheet && <div ref={menu} className="mm-menu" role="menu" aria-label="Thêm" onKeyDown={onKey}>{items}</div>}
      {open && sheet && createPortal(
        <div className="mm-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
          <div ref={menu} className="mm-sheet" role="menu" aria-label="Thêm" onKeyDown={onKey}><div className="mm-grab" />{items}</div>
        </div>, document.body)}
      {forking && createPortal(
        <ForkDialog botName={botName} at={new Date(message.createdAt)} busy={forking.busy} error={forking.error} onConfirm={() => void confirmFork()} onCancel={() => setForking(null)} />, document.body)}
      {toast && createPortal(<div className="mm-toast" role="status">{toast}</div>, document.body)}
    </span>
  )
}
