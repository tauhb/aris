import { Fragment, type JSX, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { ReadAloudButton } from './ReadAloudButton.tsx'
import { RateButtons } from './RateButtons.tsx'
import { AudioFile, isAudio } from './AudioFile.tsx'
import { FileItem } from './FileItem.tsx'
import { type Message, type MessageRating, parseMentions } from '@aris/contracts'
import type { GroupThreadState } from '../chat/groupReducer.ts'
import { routeLines, routesByAnswer, routeWhy } from '../chat/groupRoute.ts'
import { Markdown } from '../chat/Markdown.tsx'
import { copyText, plainOf } from '../chat/text.ts'
import { hueOf, initial } from '../components/Avatar.tsx'
import { Icon } from '../components/Icon.tsx'
import { GoneMark, Mascot } from '../components/Mascot.tsx'
import { fmtSize, isImage } from '../lib/files.ts'
import { fmtHm } from '../lib/time.ts'
import { subagentGroups } from './SubagentCard.tsx'
import { ReactionPicker, renderCard, StuckLine, textOf } from './Transcript.tsx'
import type { BudgetStopData } from './BudgetStopCard.tsx'
import type { MoneyPolicy } from '../lib/money.ts'
import type { GapProps } from '../chat/anchor.ts'
import { withGap } from './GapDivider.tsx'
import { parseMsgHash, revealMessage } from '../lib/msg-hash.ts'

type Member = { botId: string; name: string; mascot: string }
const GONE: Member = { botId: '', name: 'Bot đã rời nhóm', mascot: '' }
const DELETED: Member = { botId: '', name: 'Bot đã xoá', mascot: '' }
/** Linh vật của thành viên; bot đã rời nhóm thì dấu tròn xám. */
const Face = ({ b, size, working }: { b: Member; size: number; working?: boolean }) => b.botId ? <Mascot id={b.mascot} size={size} working={working} /> : <GoneMark size={size} />
const CLUSTER_MS = 5 * 60_000

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Tô `@Tên` (thành viên, người trong space) và `@everyone` trong tin của người. Luật khớp là parseMentions; ở đây chỉ tìm lại vị trí. */
function withMentions(text: string, names: string[]): ReactNode {
  const hit = parseMentions(text, names)
  const keys = [...hit.names, ...(hit.everyone ? ['everyone'] : [])].sort((a, b) => b.length - a.length)
  if (!keys.length) return text
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])@(?:${keys.map(escapeRe).join('|')})(?![\\p{L}\\p{N}_])`, 'giu')
  const out: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index))
    out.push(<b key={m.index} className="mention">{m[0]}</b>)
    last = m.index + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export function GroupTranscript({ state, members, people, meId, onReply, onReact, onRate, onOpenBot, onOpenGroup, onSkipModel, money, canRaiseBudget }: {
  state: GroupThreadState & Partial<GapProps>; members: Member[]; meId?: string
  /** Người trong space, để tô @ người. */
  people?: Array<{ userId: string; name: string }>
  /** NC15b: đơn vị tiền của công ty cho thẻ chạm trần (như chat riêng) và ai thấy nút Nâng trần. */
  money?: MoneyPolicy; canRaiseBudget?: (card: BudgetStopData) => boolean
  onReply: (m: Message) => void; onReact: (messageId: string, emoji: string, on: boolean) => void
  onRate?: (messageId: string, value: 1 | -1 | null, comment?: string) => Promise<MessageRating | null>
  onOpenBot: (botId: string) => void; onOpenGroup: (groupId: string) => void
  /** NC5: bấm "Đổi AI" ở dòng kẹt của một lượt. */
  onSkipModel?: (runId: string) => void
}): JSX.Element {
  const end = useRef<HTMLDivElement>(null)
  const draftText = Object.values(state.drafts).join('')
  const runningCount = Object.keys(state.running).length
  const lastMsg = state.messages.at(-1)
  const lines = useMemo(() => routeLines(state.messages, state.routes, state.skippedRuns), [state.messages, state.routes, state.skippedRuns])
  // biome-ignore lint/correctness/useExhaustiveDependencies: cuộn xuống khi có tin mới, nháp dài thêm hay bot mới bắt đầu làm
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }) }, [state.messages.length, draftText.length, runningCount, state.failures.length])
  // Dòng chọn bot dưới tin cuối tới sau chính tin đó: cuộn thêm khi nó hiện ra, không cuộn khi nó mất.
  const lastHasLine = !!lastMsg && lines.has(lastMsg.id)
  useEffect(() => { if (lastHasLine) end.current?.scrollIntoView?.({ block: 'end' }) }, [lastHasLine])

  // Link "#msg-<id>" (Hoạt động, thông báo): đưa tin vào giữa màn khi đã tải, rồi bỏ neo.
  // biome-ignore lint/correctness/useExhaustiveDependencies: chạy lại khi có thêm tin vì lịch sử có thể chưa tải xong
  useEffect(() => {
    const go = () => {
      const m = parseMsgHash(location.hash)
      if (!m || !revealMessage(m.id)) return
      history.replaceState(null, '', location.pathname + location.search)
    }
    go()
    window.addEventListener('hashchange', go)
    return () => window.removeEventListener('hashchange', go)
  }, [state.messages.length])

  const byId = useMemo(() => new Map(members.map((b) => [b.botId, b])), [members])
  const names = useMemo(() => [...members.map((b) => b.name), ...(people ?? []).map((x) => x.name)], [members, people])
  const wf = useMemo(() => subagentGroups(state.messages), [state.messages])
  /** Tin bot đang mở câu "vì sao trả lời". */
  const [why, setWhy] = useState<string | null>(null)
  const whyNote = useRef<HTMLParagraphElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: câu vừa mở ở tin cuối có thể nằm dưới mép khung
  useEffect(() => { whyNote.current?.scrollIntoView?.({ block: 'nearest' }) }, [why])
  const answers = useMemo(() => routesByAnswer(state.messages, state.routes), [state.messages, state.routes])
  const botOfRun = (runId: string | null | undefined) => state.runBots[runId ?? '']
  const memberOf = (botId: string | null | undefined) => (botId ? byId.get(botId) : undefined) ?? (botId && state.deletedBots.includes(botId) ? DELETED : GONE)
  const authorOf = (m: Message) => memberOf(botOfRun(m.runId))
  const personOf = (id: string | null) => state.people[id ?? ''] ?? 'Thành viên'
  const quoteAuthor = (t: Message) => t.role === 'bot' ? authorOf(t).name : t.authorId === meId ? 'Bạn' : personOf(t.authorId)
  // Thẻ do lượt của bot đăng (dòng "Đang phối hợp", "đã trả lời"…) thuộc cụm của bot đó như tin chữ;
  // thẻ ẩn trong nhóm subagent không tính.
  const isCard = (m: Message) => m.blocks.some((x) => x.type === 'card') && !wf.hidden.has(m.id)
  const inCluster = (m: Message) => m.role === 'bot' || (m.role === 'system' && isCard(m) && !!botOfRun(m.runId))
  const startsCluster = (m: Message, prev?: Message) => {
    if (!inCluster(m) || !prev || !inCluster(prev)) return true
    return botOfRun(prev.runId) !== botOfRun(m.runId) || m.createdAt.getTime() - prev.createdAt.getTime() > CLUSTER_MS
  }
  const lastUser = state.messages.findLastIndex((x) => x.role === 'user')

  const botHead = (b: Member, at?: Date) => (
    <div className="msg-head">
      {b.botId
        ? <button type="button" className="msg-who" onClick={() => onOpenBot(b.botId)}><Mascot id={b.mascot} size={22} /><span className="msg-author">{b.name}</span></button>
        : <span className="msg-who"><GoneMark size={22} /><span className="msg-author">{b.name}</span></span>}
      {at && <time>{fmtHm(at)}</time>}
    </div>
  )

  if (state.loaded && state.messages.length === 0 && runningCount === 0 && state.failures.length === 0 && !state.error) {
    return (
      <div className="transcript"><div className="empty-chat">
        <span className="mascot-stack" aria-hidden="true">{members.slice(0, 3).map((b) => <Mascot key={b.botId} id={b.mascot} size={32} />)}</span>
        <h2>Nhắn cho cả nhóm để bắt đầu</h2>
        <p>Gõ @ và tên bot để giao việc cho đúng bot đó.</p>
      </div></div>
    )
  }

  return (
    <div className="transcript"><div className="lane group-lane">
    {state.messages.map((m, i) => withGap(m, (() => {
      const b = authorOf(m)
      const card = renderCard(m, { botName: b.name, botMascot: b.mascot, answered: i < lastUser, wf, onOpenBot, onOpenGroup, shared: true, nameOf: (id) => personOf(id), meId, money, canRaiseBudget })
      if (card) {
        if (!inCluster(m) || !startsCluster(m, state.messages[i - 1])) return card
        return <div key={m.id} className="msg-row bot">{botHead(b, m.createdAt)}{card}</div>
      }
      const text = textOf(m.blocks)
      if (m.role === 'system') return text ? <p key={m.id} id={`msg-${m.id}`} className="sys-line">{text}</p> : null
      const mine = m.role === 'user' && !!meId && m.authorId === meId
      const other = m.role === 'user' && !mine
      const who = m.role === 'user' ? (mine ? 'user' : 'person') : 'bot'
      const line = lines.get(m.id)
      const answer = answers.get(m.id)
      return (
        <div key={m.id} id={`msg-${m.id}`} className={`msg-row ${who}${who === 'bot' && onRate && m.rating ? ' rated' : ''}`}>
          {m.role === 'bot' && startsCluster(m, state.messages[i - 1]) && botHead(b, m.createdAt)}
          {other && (
            <div className="msg-head">
              <span className="avatar" style={{ ['--h' as string]: hueOf(m.authorId ?? '') }}>{initial(personOf(m.authorId))}</span>
              <span className="msg-author">{personOf(m.authorId)}</span>
              <time>{fmtHm(m.createdAt)}</time>
            </div>
          )}
          {m.replyToId && (() => {
            const t = state.messages.find((x) => x.id === m.replyToId)
            return t ? <p className="reply-quote">↩ {quoteAuthor(t)}: {plainOf(textOf(t.blocks)).slice(0, 80)}</p> : null
          })()}
          {text && (m.role === 'user'
            ? <p className={`msg ${mine ? 'user' : 'person'}`}>{withMentions(text, names)}</p>
            : <div className="msg bot"><Markdown text={text} /></div>)}
          {m.blocks.some((x) => x.type === 'file') && (
            <div className="msg-files">
              {m.blocks.map((x) => {
                if (x.type !== 'file') return null
                const f = x as { fileId: string; name: string; mime: string; size: number }
                const url = `/api/files/${f.fileId}`
                // Tệp của bot đã xoá bị xoá cùng bot: không dẫn tới liên kết hỏng.
                if (m.role === 'bot' && b === DELETED) return <span key={f.fileId} className="file-chip file-gone" aria-disabled="true"><Icon name="file" />Tệp không còn</span>
                return (
                  <FileItem key={f.fileId} fileId={f.fileId} name={f.name}>
                    {isAudio(f.mime) ? <AudioFile fileId={f.fileId} name={f.name} />
                      : isImage(f.mime) ? <a href={url} target="_blank" rel="noopener noreferrer"><img className="att-img" src={url} alt={f.name} /></a>
                        : <a className="file-chip" href={url} download={f.name} title={f.name}><Icon name="file" /><span className="file-name">{f.name}</span> <small>{fmtSize(f.size)}</small></a>}
                  </FileItem>
                )
              })}
            </div>
          )}
          {(m.reactions ?? []).length > 0 && (
            <div className="reactions">
              {m.reactions.map((r) => {
                const on = !!meId && r.userIds.includes(meId)
                return <button key={r.emoji} type="button" className="reaction" aria-pressed={on} onClick={() => onReact(m.id, r.emoji, !on)}>{r.emoji} {r.userIds.length}</button>
              })}
            </div>
          )}
          {line && <p className="msg-note" role={m === lastMsg ? 'status' : undefined}>{line}</p>}
          {answer && why === m.id && <p ref={whyNote} className="msg-note" role="status">{routeWhy(answer.reason)}</p>}
          <div className="msg-actions">
            <button type="button" className="icon-btn" aria-label="Trả lời" onClick={() => onReply(m)}><Icon name="reply" /></button>
            <ReactionPicker onPick={(e) => onReact(m.id, e, true)} />
            <button type="button" className="icon-btn" aria-label="Sao chép tin nhắn" onClick={() => void copyText(text)}><Icon name="copy" /></button>
            {who === 'bot' && <ReadAloudButton id={m.id} text={text} />}
            {who === 'bot' && onRate && <RateButtons rating={m.rating} onRate={(v, c) => onRate(m.id, v, c)} />}
            {answer && <button type="button" className="icon-btn" aria-label="Vì sao bot này trả lời" title="Vì sao bot này trả lời" aria-expanded={why === m.id} onClick={() => setWhy(why === m.id ? null : m.id)}><Icon name="info" /></button>}
          </div>
        </div>
      )
    })(), state))}
      {Object.entries(state.drafts).map(([runId, t]) => {
        const botId = state.running[runId] ?? botOfRun(runId)
        // Nháp nối tiếp cụm khi tin cuối là của chính bot này.
        const continues = !!lastMsg && inCluster(lastMsg) && botOfRun(lastMsg.runId) === botId && Date.now() - lastMsg.createdAt.getTime() <= CLUSTER_MS
        return (
          <div key={`d-${runId}`} className="msg-row bot">
            {!continues && botHead(memberOf(botId))}
            <div className="msg bot draft"><Markdown text={t} /></div>
          </div>
        )
      })}
      {Object.entries(state.running).filter(([runId]) => !state.drafts[runId]).map(([runId, botId]) => {
        const b = memberOf(botId)
        const stuck = state.stuckRuns[runId]
        return (
          <Fragment key={`w-${runId}`}>
            <p className="typing g-working" role="status"><Face b={b} size={22} working />{b.name} đang làm…</p>
            {stuck && <StuckLine canSwitch={stuck.canSwitch} onSkip={onSkipModel && (() => onSkipModel(runId))} />}
          </Fragment>
        )
      })}
      {state.failures.map((f) => {
        const b = memberOf(f.botId)
        return <p key={`f-${f.runId}`} className="run-error g-error" role="alert"><Face b={b} size={18} /><span>{f.botId ? b.name : 'Bot'}: {f.error}</span></p>
      })}
      {state.error && <p className="run-error">{state.error}</p>}
      <div ref={end} />
    </div></div>
  )
}
