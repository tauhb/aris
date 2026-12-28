import { parseMentions, SIDE_ERRORS } from '@aris/contracts'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { applyDictation, beginDictation, type DictationBase } from '../lib/speech/dictation.ts'
import { safeDel, safeGet, safeSet } from '../lib/storage.ts'
import { HoldToTalk } from './HoldToTalk.tsx'
import { SkillPicker, useSkillPickerId, useSkillSlash } from './SkillPicker.tsx'

interface Member { botId: string; name: string; mascot: string; usable: boolean }
type Person = { userId: string; name: string }

export const CONFIRM_FROM = 4

/** Bot được gọi tên theo luật @ của người (tên người dài hơn thì là gọi người, trùng hẳn thì bot thắng), cộng bot đang được trả lời: cùng luật `decideGroupWake` ở máy chủ (packages/contracts/src/group-wake.ts). */
function named<M extends { botId?: string; name: string }>(text: string, members: M[], replyBotId?: string | null, people: Person[] = []): M[] {
  const p = parseMentions(text, [...members, ...people].map((x) => x.name))
  return members.filter((m) => p.everyone || p.names.includes(m.name) || (!!replyBotId && m.botId === replyBotId))
}

/** Số bot một tin sẽ đánh thức; dùng cho thẻ xác nhận. Không gọi ai thì chưa biết bot nào thức: 0. */
export function wakeCount(text: string, members: Array<{ botId?: string; name: string; usable: boolean }>, replyBotId?: string | null, people?: Person[]): number {
  return named(text, members, replyBotId, people).filter((m) => m.usable).length
}

/** Các bot sẽ bị đánh thức (chỉ khi có `@` hay đang trả lời bot), để vẽ chồng linh vật trên thẻ xác nhận. */
function wakeBots(text: string, members: Member[], replyBotId?: string | null, people?: Person[]): Member[] {
  return named(text, members, replyBotId, people).filter((m) => m.usable)
}

const WORD = /[\p{L}\p{N}_]/u
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()

/** `@` đang gõ ngay trước con trỏ: vị trí `@` và chữ lọc sau nó. */
function mentionAt(text: string, caret: number): { at: number; q: string } | null {
  let i = caret - 1
  while (i >= 0 && WORD.test(text[i]!)) i--
  if (i < 0 || text[i] !== '@') return null
  if (i > 0 && WORD.test(text[i - 1]!)) return null
  return { at: i, q: text.slice(i + 1, caret) }
}

/** Bot bảng chọn `/` lấy skill: bot được `@` sau cùng trong ô nhắn, không có thì bot trả lời mặc định của nhóm. */
export function slashBot<M extends { botId: string; name: string; usable: boolean }>(text: string, members: M[], mainBotId?: string | null, people: Person[] = []): M | null {
  const names = [...members, ...people].map((x) => x.name)
  // Xét từng `@` từ cuối lên: mỗi đoạn chỉ có một `@`, nên parseMentions trả đúng tên dài nhất khớp ở đó.
  for (let i = text.lastIndexOf('@'), end = text.length; i >= 0; end = i, i = i ? text.lastIndexOf('@', i - 1) : -1) {
    const [name] = parseMentions(text.slice(i, end), names).names
    const bot = members.find((m) => m.name === name)
    if (bot) return bot.usable ? bot : null
  }
  return members.find((m) => m.botId === mainBotId && m.usable) ?? null
}

interface Opt { key: string; name: string; insert: string; hint: string; disabled: boolean; member?: Member }

export function GroupComposer({ groupId, groupName, mainBotId, members, people, meId, running, replyTo, onCancelReply, onSend, onStopBot, onStopAll }: {
  groupId: string; members: Member[]
  /** Người trong space để gợi ý @, trừ chính mình (`meId`). */
  people?: Person[]; meId?: string
  /** Tên nhóm cho chữ gợi ý trong ô; bỏ trống thì "Nhắn nhóm". */
  groupName?: string
  /** Bot chính, để gợi ý @ ghi "Bot chính". */
  mainBotId?: string | null
  /** runId → botId của các lượt đang chạy. */
  running: Record<string, string>
  /** `botId`: tin đang trả lời là của bot đó; máy chủ đánh thức cả bot này. */
  replyTo?: { id: string; who: string; text: string; botId?: string | null } | null; onCancelReply?: () => void
  onSend: (text: string) => Promise<void>
  onStopBot: (botId: string) => void; onStopAll: () => void
}) {
  const key = `aris.draft.group.${groupId}`
  const uid = useId()
  const [text, setText] = useState(() => safeGet(key) ?? '')
  const [caret, setCaret] = useState(() => text.length)
  const [active, setActive] = useState(0)
  const [sideNote, setSideNote] = useState(false)
  /** Vị trí `@` người đã đóng bằng Esc; gõ `@` khác thì mở lại. */
  const [closedAt, setClosedAt] = useState<number | null>(null)
  const [confirm, setConfirm] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  const nextCaret = useRef<number | null>(null)
  const dict = useRef<DictationBase | null>(null)
  const [transcribing, setTranscribing] = useState(false)
  const [listening, setListening] = useState(false)
  const pickId = useSkillPickerId()
  const target = slashBot(text, members, mainBotId, people)
  const slash = useSkillSlash({ botId: target?.botId, text, caret, apply: (t, c) => { nextCaret.current = c; setText(t); setCaret(c); ref.current?.focus() } })
  useEffect(() => { const t = safeGet(key) ?? ''; setText(t); setCaret(t.length); setConfirm(false) }, [key])
  useEffect(() => { if (text) safeSet(key, text); else safeDel(key) }, [key, text])
  // biome-ignore lint/correctness/useExhaustiveDependencies: đo lại chiều cao và đặt con trỏ mỗi khi chữ đổi
  useEffect(() => {
    const el = ref.current; if (!el) return
    el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 200)}px`
    if (nextCaret.current !== null) { el.setSelectionRange(nextCaret.current, nextCaret.current); nextCaret.current = null }
  }, [text])

  const m = mentionAt(text, caret)
  const opts: Opt[] = []
  if (m && m.at !== closedAt) {
    const q = fold(m.q)
    const hit = (name: string) => !q || fold(name).split(/\s+/).some((w) => w.startsWith(q)) || fold(name).startsWith(q)
    if (hit('everyone')) opts.push({ key: 'everyone', name: '@everyone', insert: 'everyone', hint: 'Mọi bot trong nhóm', disabled: false })
    for (const b of members) {
      if (!hit(b.name)) continue
      opts.push({ key: b.botId, name: b.name, insert: b.name, member: b, disabled: !b.usable,
        hint: !b.usable ? 'Không nhận việc' : b.botId === mainBotId ? 'Bot chính' : '' })
    }
    for (const x of people ?? []) {
      // Trùng tên bot thì máy chủ hiểu là gọi bot, nên không gợi ý người đó.
      if (x.userId === meId || !hit(x.name) || members.some((b) => b.name.toLocaleLowerCase('vi') === x.name.toLocaleLowerCase('vi'))) continue
      opts.push({ key: `u:${x.userId}`, name: x.name, insert: x.name, hint: '', disabled: false })
    }
  }
  /** Người đứng sau mọi bot; `firstPerson` là chỗ bắt đầu nhóm "Người trong space". */
  const firstPerson = opts.findIndex((o) => o.key.startsWith('u:'))
  const enabled = opts.flatMap((o, i) => (o.disabled ? [] : [i]))
  const listOpen = opts.length > 0
  const cur = enabled.includes(active) ? active : (enabled[0] ?? -1)
  const optId = (i: number) => `${uid}-opt-${i}`
  // Danh sách dài hơn khung: mục đang chọn bằng phím mũi tên luôn nằm trong tầm nhìn.
  useEffect(() => { if (listOpen && cur >= 0) document.getElementById(`${uid}-opt-${cur}`)?.scrollIntoView?.({ block: 'nearest' }) }, [listOpen, cur, uid])

  function choose(o: Opt) {
    if (!m || o.disabled) return
    const ins = `@${o.insert} `
    const t = text.slice(0, m.at) + ins + text.slice(caret)
    const c = m.at + ins.length
    nextCaret.current = c
    setText(t); setCaret(c); setActive(0)
    ref.current?.focus()
  }
  function move(d: number) {
    if (!enabled.length) return
    const k = enabled.indexOf(cur)
    setActive(enabled[(k + d + enabled.length) % enabled.length]!)
  }
  async function send(force = false) {
    const t = text.trim()
    if (!t || listening) return
    // NC23b: Hỏi ngang chỉ có ở chat riêng; /hoi trong nhóm báo lỗi, không gửi vào nhóm.
    if (/^\/hoi(\s|$)/i.test(t)) { setSideNote(true); return }
    if (!force && wakeCount(t, members, replyTo?.botId, people) >= CONFIRM_FROM) { setConfirm(true); return }
    setConfirm(false); setText(''); setCaret(0)
    try { await onSend(t) } catch { setText(t); setCaret(t.length) }
  }
  function edit() { setConfirm(false); ref.current?.focus() }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    // Bộ gõ tiếng Việt đang ghép chữ: Safari báo keyCode 229 mà không bật isComposing.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (slash.onKey(e)) return
    if (listOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); return }
      // Danh sách đang mở mà mọi mục đều mờ: Enter và Tab không chọn được gì, cũng không gửi.
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) { e.preventDefault(); if (cur >= 0) choose(opts[cur]!); return }
      if (e.key === 'Escape') { e.preventDefault(); setClosedAt(m!.at); return }
    }
    if (e.key === 'Escape' && confirm) { e.preventDefault(); setConfirm(false); return }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(confirm) }
  }
  function sync(el: HTMLTextAreaElement) { setCaret(el.selectionStart ?? el.value.length) }

  const runBots = [...new Set(Object.values(running))].flatMap((id) => members.filter((b) => b.botId === id))
  const anyRunning = Object.keys(running).length > 0
  const showStop = anyRunning && !text.trim()
  const waking = confirm ? wakeBots(text, members, replyTo?.botId, people) : []

  const optRow = (o: Opt, i: number) => (
    <div key={o.key} id={optId(i)} role="option" tabIndex={-1} aria-selected={i === cur} aria-disabled={o.disabled}
      className={`g-opt${i === cur ? ' on' : ''}${o.disabled ? ' off' : ''}`}
      onMouseDown={(e) => { e.preventDefault(); choose(o) }} onMouseEnter={() => { if (!o.disabled) setActive(i) }}>
      {o.member ? <Mascot id={o.member.mascot} size={22} /> : <span className="g-opt-icon"><Icon name="users" /></span>}
      <span className="g-opt-name">{o.name}</span>
      {o.hint && <small>{o.hint}</small>}
    </div>
  )

  return (
    <div className="composer-wrap">
      {sideNote && <p className="side-hint" role="status"><Icon name="info" />{SIDE_ERRORS.group}</p>}
      <div className="g-above">
        {slash.open && target && <SkillPicker id={pickId} botName={target.name} items={slash.items} cur={slash.cur} onPick={slash.choose} onHover={slash.setActive} />}
        {listOpen && (
          <div className="g-mentions" role="listbox" id={`${uid}-list`} aria-label="Nhắc bot hoặc người">
            {(firstPerson < 0 ? opts : opts.slice(0, firstPerson)).map(optRow)}
            {firstPerson >= 0 && (
              <div role="group" aria-label="Người trong space, không gửi thông báo">
                <div className="skp-head" aria-hidden="true" onMouseDown={(e) => e.preventDefault()}><span>Người trong space</span><span>Không gửi thông báo</span></div>
                {opts.slice(firstPerson).map((o, k) => optRow(o, firstPerson + k))}
              </div>
            )}
          </div>
        )}
        {confirm && (
          <div className="g-confirm" role="alertdialog" aria-label="Xác nhận gửi">
            <span className="mascot-stack">{waking.map((b) => <Mascot key={b.botId} id={b.mascot} size={20} />)}</span>
            <span className="g-confirm-text">Tin này sẽ đánh thức {wakeCount(text, members, replyTo?.botId, people)} bot.</span>
            <button type="button" className="btn-text" onClick={edit}>Sửa lại</button>
            <button type="button" className="btn-primary" onClick={() => void send(true)}>Gửi</button>
          </div>
        )}
        {runBots.length > 0 && (
          <section className="g-running" aria-label="Đang làm">
            <span className="g-running-label">Đang làm</span>
            {runBots.map((b) => (
              <span key={b.botId} className="g-running-bot">
                <Mascot id={b.mascot} size={18} /><b>{b.name}</b>
                <button type="button" aria-label={`Dừng ${b.name}`} onClick={() => onStopBot(b.botId)}>Dừng</button>
              </span>
            ))}
          </section>
        )}
      </div>
      {replyTo && <div className="reply-bar"><span>Đang trả lời <b>{replyTo.who}</b> · {replyTo.text}</span><button type="button" className="icon-btn" aria-label="Bỏ trả lời" onClick={onCancelReply}><Icon name="x" /></button></div>}
      <div className="composer">
        <HoldToTalk key={groupId} groupId={groupId} onListening={(on, tr) => { setListening(on); setTranscribing(!!tr) }}
          onBegin={() => { dict.current = beginDictation(text, caret) }}
          onText={(t) => { if (!dict.current) return; const r = applyDictation(dict.current, t); nextCaret.current = r.caret; setText(r.text); setCaret(r.caret) }}
          onDone={() => { dict.current = null; ref.current?.focus() }} />
        <label className="visually-hidden" htmlFor={`msg-g-${groupId}`}>Tin nhắn</label>
        <textarea id={`msg-g-${groupId}`} ref={ref} rows={1} value={text} readOnly={listening} className={listening ? 'is-dictating' : undefined}
          onChange={(e) => {
            setSideNote(false)
            const el = e.target; setText(el.value); sync(el); setConfirm(false)
            if (!mentionAt(el.value, el.selectionStart ?? el.value.length)) setClosedAt(null)
          }}
          onSelect={(e) => sync(e.currentTarget)} onKeyDown={onKey}
          role="combobox" aria-expanded={listOpen || slash.open} aria-controls={listOpen ? `${uid}-list` : slash.open ? pickId : undefined}
          aria-activedescendant={listOpen && cur >= 0 ? optId(cur) : slash.open ? `${pickId}-${slash.cur}` : undefined}
          aria-autocomplete="list" placeholder={`Nhắn ${groupName ?? 'nhóm'}`} />
        {/* Thẻ xác nhận đang mở thì nút Gửi của thẻ là nút chính duy nhất. */}
        {listening && <span className={transcribing ? 'dict-live busy' : 'dict-live'}>{transcribing ? 'Đang chuyển chữ…' : 'Đang nghe…'}</span>}
        {showStop
          ? <button className="send" type="button" aria-label="Dừng cả nhóm" title="Dừng cả nhóm" onClick={onStopAll}><Icon name="stop" /></button>
          : !confirm && <button className="send" type="button" aria-label="Gửi" onClick={() => void send()} disabled={!text.trim() || listening}><Icon name="up" /></button>}
      </div>
    </div>
  )
}
