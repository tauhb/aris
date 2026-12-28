import { WorkflowDraftCard, type WorkflowDraftData } from '../workflows/WorkflowDraftCard.tsx'
import { WorkflowRunCard, type WorkflowRunData } from '../workflows/WorkflowRunCard.tsx'
import { ChannelLogo } from '../components/ChannelLogo.tsx'
import { VIA_LABEL } from '../settings/channels/labels.ts'
import { Fragment, type JSX, useEffect, useMemo, useRef, useState } from 'react'
import { ReadAloudButton } from './ReadAloudButton.tsx'
import { RateButtons } from './RateButtons.tsx'
import { AudioFile, isAudio } from './AudioFile.tsx'
import { isNoticeOnlyMessage, REACTIONS, type CitationsCard, type DraftsCard as DraftsCardData, type SuggestCard, type Message, type MessageRating, type SessionDividerCard } from '@aris/contracts'
import { SessionDivider } from './SessionDivider.tsx'
import { MessageMenu } from './MessageMenu.tsx'
import { CitationChip, CitationPanel, citeTokens, SourcesLine } from './Citations.tsx'
import type { ThreadState } from '../chat/reducer.ts'
import { Mascot } from '../components/Mascot.tsx'
import { Icon } from '../components/Icon.tsx'
import { fmtListTime } from '../lib/time.ts'
import { Markdown } from '../chat/Markdown.tsx'
import { copyText, plainOf } from '../chat/text.ts'
import { fmtSize, isImage } from '../lib/files.ts'
import { BotChangeCard, type BotChange } from './BotChangeCard.tsx'
import { BotRestoreCard, type BotRestoreCardData } from './BotRestoreCard.tsx'
import { ChoiceCard } from './ChoiceCard.tsx'
import { DraftsCard } from './DraftsCard.tsx'
import { SuggestChips } from './SuggestChips.tsx'
import { ConnectCard, type ConnectRequest } from './ConnectCard.tsx'
import { ApprovalCard, type Approval } from './ApprovalCard.tsx'
import { AskCard, type Ask } from './AskCard.tsx'
import { ToolApprovalCard, type ToolApproval } from './ToolApprovalCard.tsx'
import { NeedCard, type Need } from './NeedCard.tsx'
import { SecretRequestCard, type SecretRequest } from './SecretRequestCard.tsx'
import { navigate } from '../lib/route.ts'
import { BotMessageLine, type BotMessageCard } from './BotMessageLine.tsx'
import { SubagentCard, SubagentGroup, subagentGroups, type SubagentCardData } from './SubagentCard.tsx'
import { GoalCard, type GoalCardData } from './GoalCard.tsx'
import { BotTeamCard, type BotTeamCardData } from './BotTeamCard.tsx'
import { BotCreatedLine, BotSpawnedLine, type BotCreated, type BotSpawned } from './FleetCards.tsx'
import { SkillDraftCard, type TeachCard } from './SkillDraftCard.tsx'
import { type BotSkill, SkillText } from './SkillPicker.tsx'
import { FileItem } from './FileItem.tsx'
import { OfficeFiles, officeSets } from './OfficeFiles.tsx'
import { type MemorySavedCard, MemorySavedLine } from './MemorySavedLine.tsx'
import { type SkillSavedCard, SkillSavedLine } from './SkillSavedLine.tsx'
import { useThreadAccess } from './ThreadAccess.tsx'
import { GroupCreatedLine, HandoffLine, type GroupCreatedCard, type HandoffCard } from './GroupCards.tsx'
import { PlotCard, type PlotCardData } from './PlotCard.tsx'
import { AppPreviewCard, type AppPreviewData } from './AppPreviewCard.tsx'
import { AppPublicCard, type AppPublicData } from './AppPublicCard.tsx'
import { SearchLine, type SearchCardData } from './SearchLine.tsx'
import { BudgetStopCard, ModelOutageCard, type BudgetStopData, type ModelOutageData } from './BudgetStopCard.tsx'
import { RunCostLine, type RunCost } from './RunCostLine.tsx'
import type { MoneyPolicy } from '../lib/money.ts'
import type { GapProps } from '../chat/anchor.ts'
import { withGap } from './GapDivider.tsx'
import { parseMsgHash, revealMessage } from '../lib/msg-hash.ts'
import { ModelFailedCard, ModelReturnLine, ModelSwitchLine, type ModelFailedData, type ModelReturnCard, type ModelSwitchCard, type SwitchCred } from './ModelSwitchLine.tsx'

interface RoutineCard { name: string; label: string }

/** Dòng "Tóm tắt tin sáng · hẹn 07:00"; phần trễ (giờ chạy thật, số lần lỡ) có màu cảnh báo. */
function RoutineLine({ id, card }: { id: string; card: RoutineCard }) {
  const parts = card.label.replace(/^⏰\s*/, '').slice(card.name.length).replace(/^ · /, '').split(' · ').filter(Boolean)
  const isLate = (s: string) => /^(chạy \d|bỏ lỡ)/.test(s)
  const plain = parts.filter((s) => !isLate(s)), late = parts.filter(isLate)
  return (
    <p id={`msg-${id}`} className="rt-line">
      <Icon name="clock" /><b>{card.name}</b>
      {plain.length > 0 && <span>· {plain.join(' · ')}</span>}
      {late.length > 0 && <span className="rt-late">· {late.join(' · ')}</span>}
    </p>
  )
}

export const textOf = (blocks: Array<{ type: string; text?: string }>) => blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n')

export function ReactionPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <span className="react-picker">
      <button type="button" className="icon-btn" aria-label="Thả cảm xúc" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="smile" /></button>
      {open && <span className="react-menu" role="menu">{REACTIONS.map((e) => <button key={e} type="button" role="menuitem" aria-label={e} onClick={() => { onPick(e); setOpen(false) }}>{e}</button>)}</span>}
    </span>
  )
}

export interface CardCtx {
  /** Bot tác giả thẻ: ở chat riêng là bot của chat, ở nhóm là bot của lượt. */
  botName: string; botMascot: string
  creds?: SwitchCred[]
  onStop?: () => void; onBotHistory?: () => void; onEditModels?: () => void
  /** NC16: mở ngăn bot (thẻ đề xuất quay về mở hộp So sánh, Quay về kèm ngăn). */
  onOpenBotPanel?: () => void
  onChoose?: (text: string) => void
  /** NC23a: bot của chat riêng, cho RPC sửa bản nháp. Vắng thì thẻ bản nháp chỉ xem. */
  botId?: string
  /** Thẻ lựa chọn đã có tin người sau nó. */
  answered: boolean
  wf: ReturnType<typeof subagentGroups>
  onOpenBot?: (botId: string) => void
  onOpenGroup?: (groupId: string) => void
  /** Thẻ ở thread nhóm: không có người của thread, duyệt vẫn cần chủ bot hoặc quản trị. */
  shared?: boolean
  /** Tên người theo id (nhóm chat), cho dòng đã duyệt. */
  nameOf?: (userId: string) => string
  /** Người xem là chủ skill bot vừa lưu (thread riêng của chính mình): hiện Xem, Hoàn tác trên dòng "Đã lưu skill" khi thẻ không mang chủ skill. */
  canUndoSkill?: boolean
  /** Người đang xem: thẻ "Đã lưu skill" mang chủ skill thì chỉ người đó có Xem, Hoàn tác. */
  meId?: string
  /** Lượt (runId) nhắn từ Slack/Lark: thẻ duyệt của lượt đó ghi đã gửi nút sang đó. */
  viaOfRun?: Map<string, keyof typeof VIA_LABEL>
  /** NC15b: đơn vị tiền công ty và quyền nâng trần cho thẻ "Đã chạm trần". Thiếu thì USD, không có nút Nâng trần. */
  money?: MoneyPolicy
  canRaiseBudget?: (card: BudgetStopData) => boolean
  /** Có thì nút Nâng trần gọi hàm này (chủ bot không phải admin: mở cài đặt bot) thay vì mở trang Quản trị. */
  onRaiseBudget?: (card: BudgetStopData) => (() => void) | undefined
}

/** Vẽ thẻ theo kind, đã neo #msg-<id>; null nếu tin không có thẻ. */
export function renderCard(m: Message, ctx: CardCtx): JSX.Element | null {
  const { botName, botMascot } = ctx
  const cardOf = <T,>(kind: string) => (m.blocks.find((b) => b.type === 'card' && (b as { card: { kind?: string } }).card.kind === kind) as { card: T } | undefined)?.card
  // NC6: thẻ trích dẫn không vẽ riêng, tin vẫn vẽ như tin chữ (chip trong chữ, dòng Nguồn dưới tin).
  if (cardOf<CitationsCard>('citations')) return null
  const routine = cardOf<RoutineCard>('routine')
  if (routine) return <RoutineLine key={m.id} id={m.id} card={routine} />
  // Neo để mở đúng tin từ Hoạt động.
  const anchored = (el: JSX.Element) => <div key={m.id} id={`msg-${m.id}`}>{el}</div>
  const appPreview = cardOf<AppPreviewData>('app-preview')
  if (appPreview) return anchored(<AppPreviewCard card={appPreview} />)
  const appPublic = cardOf<AppPublicData>('app-public')
  if (appPublic) return anchored(<AppPublicCard card={appPublic} />)
  const wfDraft = cardOf<WorkflowDraftData>('workflow-draft')
  if (wfDraft) return anchored(<WorkflowDraftCard card={wfDraft} />)
  const wfRun = cardOf<WorkflowRunData>('workflow-run')
  if (wfRun) return anchored(<WorkflowRunCard card={wfRun} />)
  const need = cardOf<Need>('need')
  if (need) return anchored(<NeedCard card={need} botName={botName} />)
  const step = cardOf<{ label: string }>('agent_step')
  if (step) return anchored(<p className="agent-step">{step.label}</p>)
  const apv = cardOf<Approval>('approval')
  if (apv) return anchored(<ApprovalCard card={apv} botName={botName} />)
  const switched = cardOf<ModelSwitchCard>('model_switch')
  if (switched) return anchored(<ModelSwitchLine card={switched} at={m.createdAt} creds={ctx.creds} />)
  const divider = cardOf<SessionDividerCard>('session_divider')
  if (divider) return anchored(<SessionDivider card={divider} at={new Date(m.createdAt)} botName={botName} />)
  // NC5: bot báo xong khi chưa có kết quả. Nhãn nhỏ (đã nhắc bot) và thẻ leo thang (bot vẫn báo xong sau khi bị nhắc): không bấm được.
  const unverifiedNote = cardOf<{ text: string }>('unverified-note')
  if (unverifiedNote) return anchored(<p className="ms-line unverified-note"><Icon name="warn" /><span>{unverifiedNote.text}</span><time>{fmtListTime(new Date(m.createdAt))}</time></p>)
  const unverified = cardOf<{ text: string }>('unverified')
  if (unverified) return anchored(<div className="bm-wrap"><p className="bm stop"><Icon name="warn" /><span className="t">{unverified.text}</span><time>{fmtListTime(new Date(m.createdAt))}</time></p></div>)
  const back = cardOf<ModelReturnCard>('model_return')
  if (back) return anchored(<ModelReturnLine card={back} at={m.createdAt} creds={ctx.creds} />)
  const exhausted = cardOf<ModelFailedData>('model_failed')
  if (exhausted) return anchored(<ModelFailedCard card={exhausted} botName={botName} onEdit={ctx.onEditModels} />)
  const budgetStop = cardOf<BudgetStopData>('budget_stop')
  if (budgetStop) return anchored(<BudgetStopCard card={budgetStop} canRaise={ctx.canRaiseBudget?.(budgetStop) ?? false} money={ctx.money ?? { currency: 'USD', vndPerUsd: null }} onRaise={ctx.onRaiseBudget?.(budgetStop)} runId={m.runId} nameOf={ctx.nameOf} />)
  const outage = cardOf<ModelOutageData>('model_outage')
  if (outage) return anchored(<ModelOutageCard card={outage} runId={m.runId} nameOf={ctx.nameOf} />)
  const tool = cardOf<ToolApproval>('tool-approval')
  if (tool) return anchored(<ToolApprovalCard card={tool} botName={botName} botMascot={botMascot} shared={ctx.shared} nameOf={ctx.nameOf} sentTo={m.runId ? ctx.viaOfRun?.get(m.runId) : undefined} />)
  const change = cardOf<BotChange>('bot-change')
  if (change) return anchored(<BotChangeCard card={change} messageId={m.id} onHistory={ctx.onBotHistory} />)
  const restore = cardOf<BotRestoreCardData>('bot-restore')
  if (restore) return anchored(<BotRestoreCard card={restore} messageId={m.id} botName={botName} onOpenPanel={ctx.onOpenBotPanel} />)
  const spawned = cardOf<BotSpawned>('bot-spawned')
  if (spawned) return anchored(<BotSpawnedLine card={spawned} />)
  const created = cardOf<BotCreated>('bot-created')
  if (created) return anchored(<BotCreatedLine card={created} botName={botName} at={m.createdAt} />)
  const bm = cardOf<BotMessageCard>('bot-message')
  if (bm) return anchored(<BotMessageLine card={bm} at={m.createdAt} />)
  const team = cardOf<BotTeamCardData>('bot-team')
  if (team) return anchored(<BotTeamCard card={team} onOpenBot={ctx.onOpenBot ?? ((id) => navigate(`/app/${id}`))} />)
  const sub = cardOf<SubagentCardData>('subagent')
  if (sub) {
    if (ctx.wf.hidden.has(m.id)) return <Fragment key={m.id} />
    const group = ctx.wf.groups.get(m.id)
    return anchored(group ? <SubagentGroup cards={group} /> : <SubagentCard card={sub} />)
  }
  const goal = cardOf<GoalCardData>('goal')
  if (goal) return anchored(<GoalCard card={goal} onStop={ctx.onStop} />)
  const sreq = cardOf<SecretRequest>('secret-request')
  if (sreq) return anchored(<SecretRequestCard card={sreq} botName={botName} botMascot={botMascot} />)
  const conn = cardOf<ConnectRequest>('connect')
  if (conn) return anchored(<ConnectCard card={conn} botName={botName} botMascot={botMascot} />)
  const ask = cardOf<Ask>('ask')
  if (ask) return anchored(<AskCard card={ask} botName={botName} botMascot={botMascot} />)
  const memSaved = cardOf<MemorySavedCard>('memory_saved')
  if (memSaved) return anchored(<MemorySavedLine card={memSaved} owner={!!ctx.meId && ctx.meId === memSaved.ownerUserId && ctx.canUndoSkill !== false} />)
  const saved = cardOf<SkillSavedCard>('skill_saved')
  if (saved) return anchored(<SkillSavedLine card={saved} at={m.createdAt} owner={saved.ownerUserId ? !!ctx.meId && ctx.meId === saved.ownerUserId && ctx.canUndoSkill !== false : !!ctx.canUndoSkill} />)
  const teach = cardOf<TeachCard>('teach')
  if (teach) return anchored(<SkillDraftCard card={teach} botName={botName} botMascot={botMascot} />)
  const handoff = cardOf<HandoffCard>('handoff')
  if (handoff) return anchored(<HandoffLine card={handoff} at={m.createdAt} />)
  const made = cardOf<GroupCreatedCard>('group-created')
  if (made) return anchored(<GroupCreatedLine card={made} onOpen={ctx.onOpenGroup ?? ((id) => navigate(`/app/g/${id}`))} />)
  const plot = cardOf<PlotCardData>('plot')
  if (plot) return anchored(<PlotCard card={plot} />)
  const search = cardOf<SearchCardData>('search')
  if (search) return anchored(<SearchLine card={search} />)
  const drafts = cardOf<DraftsCardData>('drafts')
  if (drafts) return anchored(<DraftsCard card={drafts} messageId={m.id} botId={ctx.botId} onUse={ctx.onChoose} />)
  const choice = cardOf<{ question: string; options: string[] }>('choice')
  if (choice) return anchored(<ChoiceCard card={choice} answered={ctx.answered} onChoose={(t) => ctx.onChoose?.(t)} />)
  return null
}

/** NC5: dòng "AI chưa phản hồi" của lượt đang chờ model. Có model để đổi thì nút "Đổi AI"; hết thì "Thêm AI dự phòng" nếu nơi dùng có lối sửa. */
export function StuckLine({ canSwitch, onSkip, onEditModels }: { canSwitch: boolean; onSkip?: () => void; onEditModels?: () => void }): JSX.Element {
  return (
    <p className="run-error act stuck" role="status">
      <span>AI chưa phản hồi.</span>
      {canSwitch && onSkip
        ? <button type="button" className="text-act" onClick={onSkip}>Đổi AI</button>
        : onEditModels && <button type="button" className="text-act" onClick={onEditModels}>Thêm AI dự phòng</button>}
    </p>
  )
}

export function Transcript({ botName, botMascot, state, meId, creds, onChoose, onStop, onReply, onReact, onRate, onBotHistory, onOpenBotPanel, onEditModels, onSkipModel, agentBot = false, skills, money, canRaiseBudget, onRaiseBudget, runCosts, menu, sealed = false }: {
  botName: string; botMascot: string; state: ThreadState & Partial<GapProps>; meId?: string
  /** Skill bot thấy: `/tên` trong tin người hiện thành chip. */
  skills?: BotSkill[] | null
  /** Nút Dừng trên thẻ mục tiêu: đúng đường Dừng của khung nhắn. */
  onStop?: () => void
  onChoose?: (text: string) => void; onReply?: (m: Message) => void; onReact?: (messageId: string, emoji: string, on: boolean) => void
  /** NC20: chấm 👍/👎 kèm nhận xét; vắng thì không hiện nút. */
  onRate?: (messageId: string, value: 1 | -1 | null, comment?: string) => Promise<MessageRating | null>
  onBotHistory?: () => void
  onOpenBotPanel?: () => void
  /** Nhà cung cấp để lấy logo ở dòng chuyển model. */
  creds?: SwitchCred[]
  /** Thẻ hết chuỗi: mở ngăn bot ở tab Cài đặt để sửa danh sách model. */
  onEditModels?: () => void
  /** NC5: nút "Đổi AI" ở dòng kẹt: bỏ model đang chờ, sang model kế trong chuỗi. */
  onSkipModel?: (runId: string) => void
  /** Bot chạy bằng CLI: lỗi của lượt có đường đổi model ngay tại chỗ. */
  agentBot?: boolean
  /** NC15b: đơn vị tiền công ty; chi phí theo runId (dòng chi phí dưới tin bot cuối của lượt); ai được nâng trần ở thẻ "Đã chạm trần". */
  money?: MoneyPolicy
  runCosts?: Map<string, RunCost>
  canRaiseBudget?: (card: BudgetStopData) => boolean
  onRaiseBudget?: (card: BudgetStopData) => (() => void) | undefined
  /** NC23a: nút "Thêm" trên tin (chat riêng với bot). Vắng thì không có nút. */
  menu?: { botId: string; canFork: boolean; canRoutine: boolean }
  /** GĐ 3 đợt 4: cuộc mật không có cảm xúc, đọc to, gợi ý. */
  sealed?: boolean
}) {
  const end = useRef<HTMLDivElement>(null)
  // Quản trị xem thread người khác: không trả lời, không thả cảm xúc thay người đó.
  const { readOnly, personName } = useThreadAccess()
  const draftText = Object.values(state.drafts).join('')
  /** NC23a: chữ của tin người đã mở lượt `runId` (gần nhất có seq nhỏ hơn); không có thì tin người gần nhất phía trước. */
  const userTextOfRun = (runId: string | null, seq: number) => {
    const before = state.messages.filter((x) => x.role === 'user' && x.seq < seq)
    const mine = runId ? before.filter((x) => x.runId === runId) : []
    const pick = (mine.length ? mine : before).reduce<Message | null>((a, x) => (!a || x.seq > a.seq ? x : a), null)
    return pick ? textOf(pick.blocks) : ''
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: cuộn xuống khi có tin mới hoặc nháp dài thêm
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }) }, [state.messages.length, draftText.length])

  // Link "Xem tin" từ lịch sử routine: đưa thẻ routine vào giữa màn khi tin đã có, rồi bỏ neo để tin mới lại cuộn xuống cuối.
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

  // Lượt lỗi vì hết chuỗi đã có thẻ báo, dòng lỗi chung chỉ lặp lại. Lỗi khác (nén, chuỗi một model) không có thẻ thì vẫn hiện.
  const failedWithCard = !!state.errorRunId && state.messages.some((m) => m.runId === state.errorRunId && m.blocks.some((b) => b.type === 'card' && (b.card.kind === 'model_failed' || b.card.kind === 'budget_stop')))
  // NC15b: tin bot cuối của mỗi lượt mang dòng chi phí.
  const lastBotOfRun = useMemo(() => { const o = new Map<string, string>(); for (const x of state.messages) if (x.role === 'bot' && x.runId) o.set(x.runId, x.id); return o }, [state.messages])
  const wf = useMemo(() => subagentGroups(state.messages), [state.messages])
  // Tệp Office của một lượt bot gộp với ảnh trang và PDF gửi cùng lượt.
  const office = useMemo(() => officeSets(state.messages), [state.messages])
  const withCost = (m: Message, el0: JSX.Element): JSX.Element => {
    const el = withGap(m, el0, state) as JSX.Element
    const cost = m.runId && lastBotOfRun.get(m.runId) === m.id ? runCosts?.get(m.runId) : undefined
    return cost?.show && money ? <Fragment key={m.id}>{el}<div className="msg-row bot"><RunCostLine cost={cost} money={money} /></div></Fragment> : el
  }
  // NC23a: chip gợi ý chỉ dưới tin cuối của thread, khi tin đó có thẻ suggest (nhiều thẻ thì lấy thẻ đầu). Có tin mới hay run đang chạy thì ẩn.
  // Tin thông báo (chỉ thẻ "Đã nhớ", memory review ghi riêng sau câu trả lời) không tính là tin cuối.
  const lastMsg = state.messages.findLast((m) => !isNoticeOnlyMessage(m.blocks))
  const suggest = !sealed && !readOnly && !state.activeRunId && onChoose && lastMsg?.role === 'bot'
    ? (lastMsg.blocks.find((b) => b.type === 'card' && (b as { card: { kind?: string } }).card.kind === 'suggest') as { card: SuggestCard } | undefined)?.card
    : undefined
  const lastUser = state.messages.findLastIndex((x) => x.role === 'user')
  const viaOfRun = useMemo(() => new Map(state.messages.flatMap((x) => (x.role === 'user' && x.via && x.runId ? [[x.runId, x.via] as const] : []))), [state.messages])
  // NC6: chỉ một panel trích dẫn mở một lúc, nhớ tin và số đang mở.
  const [openCite, setOpenCite] = useState<{ msgId: string; n: number } | null>(null)
  const citesOf = (m: Message) => (m.role === 'bot' ? (m.blocks.find((b) => b.type === 'card' && b.card.kind === 'citations') as { card: CitationsCard } | undefined)?.card.items ?? [] : [])
  const openMsg = openCite ? state.messages.find((x) => x.id === openCite.msgId) : undefined
  const openItems = openMsg ? citesOf(openMsg) : []
  const openItem = openCite ? openItems.find((i) => i.n === openCite.n) : undefined
  if (state.loaded && state.messages.length === 0 && !state.activeRunId) {
    return (
      <div className="transcript"><div className="empty-chat">
        <Mascot id={botMascot} size={56} />
        {readOnly
          ? <h2>{personName ?? 'Người này'} chưa nhắn {botName}</h2>
          : <><h2>Nhắn cho {botName} để bắt đầu</h2>
            <p>{sealed ? `Ở đây ${botName} chỉ đọc dữ liệu và hỏi lại bạn, không làm việc gì thay bạn.` : `Giao việc như với một đồng nghiệp: ${botName} làm xong sẽ báo lại ở đây.`}</p></>}
      </div></div>
    )
  }
  return (
    <>
    <div className="transcript"><div className="lane">
    {state.messages.map((m, i) => withCost(m, (() => {
      const shown = renderCard(m, { botName, botMascot, creds, onStop, onBotHistory, onOpenBotPanel, onEditModels, onChoose, botId: menu?.botId,
        answered: i < lastUser, wf, canUndoSkill: !readOnly, meId, viaOfRun, money, canRaiseBudget, onRaiseBudget })
      if (shown) return shown
      if (office.hidden.has(m.id)) return <Fragment key={m.id} />
      const set = office.start.get(m.id)
      if (set) return <div key={m.id} id={`msg-${m.id}`} className="msg-row bot"><OfficeFiles files={set} /></div>
      const text = textOf(m.blocks)
      const cites = citesOf(m)
      const openN = (n: number) => setOpenCite({ msgId: m.id, n })
      const chip = (n: number) => {
        const item = cites.find((c) => c.n === n)
        return item ? <CitationChip n={n} item={item} active={openCite?.msgId === m.id && openCite.n === n} onOpen={openN} /> : `[${n}]`
      }
      return (
        <div key={m.id} id={`msg-${m.id}`} className={`msg-row ${m.role === 'user' ? 'user' : 'bot'}${m.role === 'bot' && onRate && m.rating ? ' rated' : ''}`}>
          {m.replyToId && (() => {
            const t = state.messages.find((x) => x.id === m.replyToId)
            return t ? <p className="reply-quote">↩ {t.role === 'user' ? 'Bạn' : botName}: {plainOf(textOf(t.blocks)).slice(0, 80)}</p> : null
          })()}
          {text && (m.role === 'user' ? <p className="msg user"><SkillText text={text} skills={skills} /></p> : <div className="msg bot">{cites.length ? <Markdown text={citeTokens(text, cites)} cite={chip} /> : <Markdown text={text} />}</div>)}
          {cites.length > 0 && <SourcesLine items={cites} onOpen={openN} />}
          {m.role === 'user' && m.via && <p className="msg-via"><ChannelLogo kind={m.via} size={14} /><span>{VIA_LABEL[m.via]}</span></p>}
          {m.blocks.some((b) => b.type === 'file') && (
            <div className="msg-files">
              {m.blocks.map((b) => {
                if (b.type !== 'file') return null
                const f = b as { fileId: string; name: string; mime: string; size: number }
                const url = `/api/files/${f.fileId}`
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
                const mine = !!meId && r.userIds.includes(meId)
                return <button key={r.emoji} type="button" className="reaction" aria-pressed={mine} disabled={readOnly} onClick={() => onReact?.(m.id, r.emoji, !mine)}>{r.emoji} {r.userIds.length}</button>
              })}
            </div>
          )}
          <div className="msg-actions">
            {!readOnly && <button type="button" className="icon-btn" aria-label="Trả lời" onClick={() => onReply?.(m)}><Icon name="reply" /></button>}
            {!readOnly && !sealed && <ReactionPicker onPick={(e) => onReact?.(m.id, e, true)} />}
            <button type="button" className="icon-btn" aria-label="Sao chép tin nhắn" onClick={() => void copyText(text)}><Icon name="copy" /></button>
            {m.role === 'bot' && !sealed && <ReadAloudButton id={m.id} text={text} />}
            {m.role === 'bot' && onRate && <RateButtons rating={m.rating} onRate={(v, c) => onRate(m.id, v, c)} />}
            {menu && <MessageMenu message={m} botId={menu.botId} botName={botName} canFork={menu.canFork} canRoutine={menu.canRoutine} readOnly={readOnly} userTextOfRun={userTextOfRun} />}
          </div>
        </div>
      )
    })()))}
      {suggest && lastMsg && <SuggestChips key={lastMsg.id} items={suggest.items} onSend={onChoose!} />}
      {Object.entries(state.drafts).map(([runId, t]) => <div key={`d-${runId}`} className="msg bot draft"><Markdown text={t} /></div>)}
      {!readOnly && state.stuck && state.stuck.runId === state.activeRunId && (
        <StuckLine canSwitch={state.stuck.canSwitch} onSkip={onSkipModel && (() => onSkipModel(state.stuck!.runId))} onEditModels={onEditModels} />
      )}
      {state.activeRunId && !draftText && <p className="typing">{botName} đang làm…</p>}
      {state.error && !failedWithCard && (agentBot && onEditModels
        ? <p className="run-error act"><span>{state.error.replace(/^Bot gặp lỗi: /, '')}</span><button type="button" className="text-act" onClick={onEditModels}>Đổi model</button></p>
        : <p className="run-error">{state.error}</p>)}
      <div ref={end} />
    </div></div>
    {openCite && openItem && <CitationPanel key={`${openCite.msgId}-${openItem.n}`} item={openItem} others={openItems} onOpen={(n) => setOpenCite({ msgId: openCite.msgId, n })} onClose={() => setOpenCite(null)} />}
    </>
  )
}
