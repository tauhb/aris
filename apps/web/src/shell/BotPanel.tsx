import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { BotListItem, BotNotify } from '@aris/contracts'
import type { z } from 'zod'
import { ComputerCard, ComputerScreen, hasScreen, useComputerStatus } from '../computer/ComputerCard.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { BotApprovalsSection } from '../settings/Approvals.tsx'
import { RoutineList } from '../routines/RoutineList.tsx'
import { BotActivity } from './BotActivity.tsx'
import { BotSkills } from './BotSkills.tsx'
import { BotKnowledge } from './BotKnowledge.tsx'
import { BotConnections } from './BotConnections.tsx'
import { BotFiles } from './BotFiles.tsx'
import { CustomerFiles } from './CustomerFiles.tsx'
import { BotFrom, BotKids } from './BotKids.tsx'
import { BotMoreMenu } from './BotManage.tsx'
import { BotDraftBar, type Draft } from './BotDraftBar.tsx'
import { BotVersions } from './BotVersions.tsx'
import { BotRatings } from './BotRatings.tsx'
import { ImproveDialog } from './ImproveDialog.tsx'
import { BotVoice } from './BotVoice.tsx'
import { BotModels } from './BotModels.tsx'
import { InstructionsHistory, revisionsKey } from './InstructionsHistory.tsx'
import { MemoryPanel } from './MemoryPanel.tsx'
import { ApiThreads } from './ApiThreads.tsx'
import { OtherThreads } from './OtherThreads.tsx'
import { PanelSec } from './PanelSec.tsx'

type BotT = z.infer<typeof BotListItem>
const TABS = [['settings', 'Cài đặt'], ['activity', 'Hoạt động'], ['ratings', 'Đánh giá']] as const
type TabId = (typeof TABS)[number][0]
const NOTIFY: Array<[BotNotify, string]> = [['all', 'Xong hoặc cần'], ['needs', 'Chỉ khi cần'], ['off', 'Tắt']]

export function BotPanel({ bot, spaceName, onPatch, kids = [], onOpenBot, memoryTick = 0, onDelete, onDuplicate, onArchive, isAris = false, onClose, historyTick = 0, approvalsTick = 0, modelsTick = 0, botView: botViewProp, onBotView, onOpenThread, onOpenApiThread, draft, draftOpen = false, onDraftOpen, initialTab, meId, onImprove, isAdmin = false }: {
  bot: BotT; spaceName: string
  onPatch: (patch: Partial<BotT>) => Promise<void>
  /** Bot con còn hoạt động của bot này, lọc từ danh sách bot. */
  kids?: BotT[]
  /** Mở bot khác (bot cha, bot con). */
  onOpenBot?: (id: string) => void
  memoryTick?: number; onClose?: () => void
  /** Mở hộp xoá bot; Shell vẽ hộp để menu chuột phải dùng chung. */
  onDelete?: (botId: string) => void
  /** Mở hộp Nhân bản ở Shell (cùng hộp với menu chuột phải). */
  onDuplicate?: (botId: string) => void
  /** Lưu trữ bot; Shell hiện thông báo Đã lưu trữ kèm Hoàn tác. */
  onArchive?: (botId: string) => void
  /** Aris (bot mặc định): khối Quản lý bot không có Lưu trữ, Xoá. */
  isAris?: boolean
  /** Tăng số này để về tab Cài đặt, mở khối chỉ dẫn và lịch sử. */
  historyTick?: number
  /** Tăng số này để về tab Cài đặt, mở và cuộn tới khối Duyệt thao tác. */
  approvalsTick?: number
  /** Tăng số này để về tab Cài đặt và mở khối Model. */
  modelsTick?: number
  /** Shell giữ dạng hiện tại để header đổi được; không truyền thì ngăn tự giữ. */
  botView?: boolean; onBotView?: (v: boolean) => void
  /** Quản trị mở thread của người khác với bot này (chỉ đọc). Không truyền thì không có mục Thread của người khác. */
  onOpenThread?: (userId: string) => void
  /** NC11: mở hội thoại do khoá API của chính người xem tạo. */
  onOpenApiThread?: (threadId: string) => void
  /** NC16: nháp của bot (người điều khiển). Có nháp và draftOpen thì ngăn đổi sang chế độ nháp. */
  draft?: Draft | null
  draftOpen?: boolean
  /** Bấm Sửa thử trong nháp hoặc Mở nháp ở mục Phiên bản. */
  onDraftOpen?: () => void
  /** NC20: Sidebar mở thẳng tab này (chấm Cần xem → ratings). `n` đổi thì chuyển tab lại dù giá trị cũ giống. */
  initialTab?: { tab: TabId; n: number }
  /** Người đang xem (để dựng link Mở hội thoại). */
  meId?: string | null
  /** Mở hộp Cải thiện bot (Task 15); không truyền thì tab Đánh giá không có nút. */
  onImprove?: () => void
  /** Quản trị công ty: thấy link đặt Model phụ trong hộp Cải thiện bot. */
  isAdmin?: boolean
}) {
  const rpc = useRpc(); const qc = useQueryClient()
  // Cùng khoá với ngăn ghi chú. Ghi chú bot là của riêng người xem nên canEdit luôn đúng; quyền sửa bot là bot.canManage.
  const mem = useQuery({ queryKey: ['memory', 'bot', bot.id], queryFn: () => rpc.memory.get({ scope: 'bot', botId: bot.id }) })
  const revs = useQuery({ queryKey: revisionsKey(bot.id), queryFn: () => rpc.bots.revisions({ botId: bot.id, field: 'instructions' }) })
  const tabsId = useId()
  const [tab, setTab] = useState<TabId>(initialTab?.tab ?? 'settings')
  const tabs = TABS.filter(([v]) => v !== 'ratings' || bot.canManage)
  // biome-ignore lint/correctness/useExhaustiveDependencies: chỉ chạy khi Shell đổi yêu cầu mở tab
  useEffect(() => { if (initialTab) setTab(initialTab.tab) }, [initialTab?.n])
  // Mất quyền quản lý (hay đổi sang bot không quản lý được) thì rời tab Đánh giá.
  useEffect(() => { if (tab === 'ratings' && !bot.canManage) setTab('settings') }, [tab, bot.canManage])
  // Mở lịch sử chỉ dẫn từ thẻ trong chat thì về tab Cài đặt.
  useEffect(() => { if (historyTick) setTab('settings') }, [historyTick])
  useEffect(() => { if (approvalsTick) setTab('settings') }, [approvalsTick])
  useEffect(() => { if (modelsTick) setTab('settings') }, [modelsTick])
  const pc = useComputerStatus(bot.id)
  const canScreen = !!pc.data && hasScreen(pc.data)
  // Mặc định là màn máy; nút ở góc đổi sang linh vật và tên bot.
  const [ownBotView, setOwnBotView] = useState(false)
  const botView = botViewProp ?? ownBotView
  const setBotView = onBotView ?? setOwnBotView
  // biome-ignore lint/correctness/useExhaustiveDependencies: đổi sang bot khác thì về màn máy
  useEffect(() => { setOwnBotView(false) }, [bot.id])
  const showScreen = canScreen && !botView
  const [instructions, setInstructions] = useState(bot.instructions)
  const [saved, setSaved] = useState(false)
  const [versionLive, setVersionLive] = useState(0)
  const [improveOpen, setImproveOpen] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: đổi sang bot khác thì đóng hộp Cải thiện
  useEffect(() => { setImproveOpen(false) }, [bot.id])
  // biome-ignore lint/correctness/useExhaustiveDependencies: đặt lại ô instructions khi đổi sang bot khác hoặc bot được cập nhật
  useEffect(() => { setInstructions(bot.instructions); setSaved(false); void qc.invalidateQueries({ queryKey: revisionsKey(bot.id) }) }, [bot.id, bot.instructions])
  // Mô tả cho bot khác thấy: lưu khi rời ô nếu nội dung đổi.
  const [desc, setDesc] = useState(bot.description)
  const descBox = useRef<HTMLTextAreaElement>(null)
  // Đang gõ thì không ghi đè nháp bằng giá trị mới từ nơi khác.
  useEffect(() => { if (document.activeElement !== descBox.current) setDesc(bot.description) }, [bot.description])
  const [notify, setNotify] = useState(bot.notify)
  useEffect(() => { setNotify(bot.notify) }, [bot.notify])
  const pickNotify = useMutation({
    mutationFn: (v: BotNotify) => rpc.bots.setNotify({ id: bot.id, notify: v }),
    onMutate: (v) => setNotify(v),
    onError: () => setNotify(bot.notify),
    onSettled: () => qc.invalidateQueries({ queryKey: ['bots'] }),
  })
  // Lượt mới hoặc thẻ chờ mới thì tải lại Hoạt động và Tệp ngay, không chờ tới kỳ.
  const tick = `${bot.lastRun?.id}:${bot.lastRun?.status}:${bot.waiting?.messageId}`

  return (
    <aside className="panel" aria-label={`Ngăn của ${bot.name}`}>
      {(canScreen || (bot.canManage && onDuplicate && onArchive && onDelete)) && (
        <div className="panel-tools">
          {bot.canManage && onDuplicate && onArchive && onDelete && (
            <BotMoreMenu key={bot.id} bot={bot} notes={mem.data?.items.length ?? 0} canArchive={!isAris}
              onDuplicate={() => onDuplicate(bot.id)} onArchive={() => onArchive(bot.id)} onDelete={() => onDelete(bot.id)} />
          )}
          {canScreen && <button type="button" className="icon-btn" title={showScreen ? 'Hiện linh vật và tên bot' : 'Hiện màn hình máy'}
            aria-label={showScreen ? `Hiện linh vật và tên ${bot.name}` : `Hiện màn hình máy của ${bot.name}`} onClick={() => setBotView(showScreen)}>
            {showScreen ? <Mascot id={bot.mascot} size={20} /> : <Icon name="monitor" />}
          </button>}
        </div>
      )}
      {showScreen
        ? <ComputerScreen botId={bot.id} botName={bot.name} />
        : <div className="identity"><Mascot id={bot.mascot} size={56} label={`Linh vật của ${bot.name}`} /><h2>{bot.name}</h2><p>{spaceName}</p></div>}
      {draft && draftOpen ? (
        <div className="bot-tabpanel draft-mode"><BotDraftBar botId={bot.id} botName={bot.name} draft={draft} /></div>
      ) : <>
      <div className="bot-tabs" role="tablist" aria-label={`Ngăn của ${bot.name}`}>
        {tabs.map(([v, l]) => (
          <button type="button" role="tab" key={v} id={`${tabsId}-${v}-t`} aria-controls={`${tabsId}-${v}`} aria-selected={tab === v} tabIndex={tab === v ? 0 : -1}
            onClick={() => setTab(v)} onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
              const i = tabs.findIndex(([t]) => t === v)
              const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]![0]
              setTab(next); document.getElementById(`${tabsId}-${next}-t`)?.focus()
            }}>
            {l}{v === 'activity' && bot.waiting && tab !== v && <span className="sdot wait" role="img" aria-label="Có việc cần bạn" />}
            {v === 'ratings' && bot.needsReview && tab !== v && <span className="review-dot" role="img" aria-label="Cần xem" />}
          </button>
        ))}
      </div>
      <div className="bot-tabpanel" role="tabpanel" id={`${tabsId}-settings`} aria-labelledby={`${tabsId}-settings-t`} hidden={tab !== 'settings'}>
        <BotFrom bot={bot} onOpen={(id) => onOpenBot?.(id)} />
        <section className="psec">
          <header><label className="plain" htmlFor="bp-desc">Mô tả</label></header>
          <div className="desc">
            <textarea id="bp-desc" ref={descBox} value={desc} maxLength={200} readOnly={!bot.canManage} placeholder="Bot khác thấy bot này làm gì"
              onChange={(e) => setDesc(e.target.value)} onBlur={() => { const t = desc.trim(); setDesc(t); if (t !== bot.description.trim()) void onPatch({ description: t }) }} />
          </div>
        </section>
        <BotModels bot={bot} readOnly={!bot.canManage} openTick={modelsTick} />
        <BotVoice botId={bot.id} />
        {bot.engine !== 'agent' && <BotConnections bot={bot} readOnly={false} />}
        {bot.engine !== 'agent' && <BotSkills bot={bot} readOnly={false} />}
        {bot.engine !== 'agent' && <BotKnowledge bot={bot} />}
        <PanelSec title="Chỉ dẫn cho Agent" openTick={historyTick} meta={revs.data?.length ? `${revs.data.length + 1} bản` : undefined}>
          <div className="field"><label htmlFor="bp-ins" className="visually-hidden">Chỉ dẫn cho Agent</label>
            <textarea id="bp-ins" value={instructions} maxLength={20000} readOnly={!bot.canManage} onChange={(e) => { setInstructions(e.target.value); setSaved(false) }}
              placeholder={`${bot.name} làm việc gì, cho ai, giọng thế nào`} /></div>
          {bot.canManage && (
            <div className="ins-save">
              <button type="button" className="ghost" disabled={instructions === bot.instructions} onClick={async () => { await onPatch({ instructions }); setSaved(true) }}>Lưu chỉ dẫn</button>
              {saved && <span className="saved">Đã lưu</span>}
            </div>
          )}
          <InstructionsHistory botId={bot.id} current={bot.instructions} canRestore={bot.canManage} />
        </PanelSec>
        <PanelSec title="Phiên bản" meta={versionLive ? `bản ${versionLive}` : undefined}><BotVersions botId={bot.id} botName={bot.name} canControl={!!bot.canManage} onLive={setVersionLive} hasDraft={!!draft} onDraft={onDraftOpen} /></PanelSec>
        <BotKids bot={bot} kids={kids} onOpen={(id) => onOpenBot?.(id)} onPatch={onPatch} readOnly={!bot.canManage} />
        <BotApprovalsSection bot={bot} openTick={approvalsTick} />
        <MemoryPanel bot={bot} tick={memoryTick} compact />
        <RoutineList scope={{ botId: bot.id }} bot={bot} onLeave={onClose} defaultOpen={false} />
        {onOpenThread && <OtherThreads botId={bot.id} onOpen={onOpenThread} />}
        {onOpenApiThread && <ApiThreads botId={bot.id} onOpen={onOpenApiThread} />}
        <section className="psec" aria-labelledby="h-notify">
          <header><h3 id="h-notify">Báo cho bạn</h3></header>
          <fieldset className="notify-seg" aria-labelledby="h-notify">
            {NOTIFY.map(([v, l]) => <button type="button" key={v} aria-pressed={notify === v} onClick={() => pickNotify.mutate(v)}>{l}</button>)}
          </fieldset>
          {pickNotify.error && <p className="form-error small mem-pad" role="alert">{(pickNotify.error as Error).message}</p>}
        </section>
      </div>
      <div className="bot-tabpanel" role="tabpanel" id={`${tabsId}-activity`} aria-labelledby={`${tabsId}-activity-t`} hidden={tab !== 'activity'}>
        <ComputerCard botId={bot.id} botName={bot.name} defaultOpen={false} />
        <BotActivity bot={bot} tick={tick} onLeave={onClose} />
        <BotFiles bot={bot} tick={tick} />
        {/* Bot CLI (agent) không trả lời khách nên không có thư mục này. */}
        {bot.engine !== 'agent' && <CustomerFiles bot={bot} canEdit={!!bot.canManage} />}
      </div>
      {bot.canManage && (
        <div className="bot-tabpanel" role="tabpanel" id={`${tabsId}-ratings`} aria-labelledby={`${tabsId}-ratings-t`} hidden={tab !== 'ratings'}>
          {tab === 'ratings' && <BotRatings bot={bot} meId={meId} onImprove={() => { onImprove?.(); setImproveOpen(true) }} />}
        </div>
      )}
      </>}
      {improveOpen && bot.canManage && <ImproveDialog bot={bot} isAdmin={isAdmin} onClose={() => setImproveOpen(false)} onOpenDraft={onDraftOpen} />}
    </aside>
  )
}
