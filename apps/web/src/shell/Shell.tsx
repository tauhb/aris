import { FileStates } from './FileItem.tsx'
import { resetVoiceList } from '../lib/speech/useVoice.ts'
import { clearApprovalDrafts } from '../today/WorkflowApprovalsBlock.tsx'
import { clearKept } from '../workflows/kept-drafts.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useThread } from '../chat/useThread.ts'
import { useMarkRead } from '../chat/useMarkRead.ts'
import { useAuth } from '../lib/auth.ts'
import { WaitingPage } from '../pages/WaitingPage.tsx'
import { disablePush, syncPush } from '../lib/push.ts'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { plainOf } from '../chat/text.ts'
import { uploadFile } from '../lib/files.ts'
import { tabTitle, useNotifications } from '../lib/notify.ts'
import { Icon } from '../components/Icon.tsx'
import { desktop, waitingCount } from '../lib/desktop.ts'
import { DesktopUpdate } from './DesktopUpdate.tsx'
import { type AdminSection, type AppPage, navigate, pageListScreen, replaceRoute, panelTabOf, searchWithout, searchWithoutTab, searchWithoutView, useApiView, useSealedView, useSearch, useViewUser, useWorkView } from '../lib/route.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { AdminPage } from '../admin/AdminPage.tsx'
import { RoutinesPage } from '../pages/RoutinesPage.tsx'
import { MemoryPage } from '../pages/MemoryPage.tsx'
import { KnowledgePage } from '../pages/KnowledgePage.tsx'
import { AppsPage } from '../pages/AppsPage.tsx'
import { TablePage } from '../tables/TablePage.tsx'
import { TablesPage } from '../tables/TablesPage.tsx'
import { WorkflowPage } from '../workflows/WorkflowPage.tsx'
import { WorkflowsPage } from '../workflows/WorkflowsPage.tsx'
import { TodayPage } from '../pages/TodayPage.tsx'
import { AppDetailPage } from '../pages/AppDetailPage.tsx'
import { SkillsPage } from '../pages/SkillsPage.tsx'
import type { Mascot, Message, ProductEventT } from '@aris/contracts'
import { mascotColor } from '../components/Mascot.tsx'
import { effectiveLabel } from '../settings/Approvals.tsx'
import { Settings, useSettingsParam } from '../settings/Settings.tsx'
import { useBotSkills } from './SkillPicker.tsx'
import { BotPanel } from './BotPanel.tsx'
import { SideChat } from './SideChat.tsx'
import { useSideChat } from '../chat/useSideChat.ts'
import { BotTryPanel } from './BotTryPanel.tsx'
import { draftKey } from './bot-version-keys.ts'
import { DeleteBot } from './DeleteBot.tsx'
import { DuplicateBot } from './DuplicateBot.tsx'
import { ImportBot } from './ImportBot.tsx'
import { ImportTeam } from './ImportTeam.tsx'
import { ExportTeam } from './ExportTeam.tsx'
import { useBotModels } from './BotModels.tsx'
import { Composer } from './Composer.tsx'
import { GroupSettings } from './GroupSettings.tsx'
import { MsgGoneToast } from './MsgGoneToast.tsx'
import { GroupView, useGroupLists, useGroupPage } from './GroupView.tsx'
import { NewBot } from './NewBot.tsx'
import { NewGroup } from './NewGroup.tsx'
import { NewSpace } from './NewSpace.tsx'
import { ReadOnlyBar } from './ReadOnlyBar.tsx'
import { SealedNotice } from './SealedNotice.tsx'
import { WorkNotice } from './WorkNotice.tsx'
import { Sidebar } from './Sidebar.tsx'
import { ThreadAccess } from './ThreadAccess.tsx'
import { ShareDialog } from './ShareDialog.tsx'
import { TopBar } from './TopBar.tsx'
import { ContextGauge, GaugeNotice } from './ContextGauge.tsx'
import { Inbox } from '../inbox/Inbox.tsx'
import { useInboxSummary } from '../inbox/useInbox.ts'
import { canRaiseBudget, isBudgetAdmin } from './BudgetStopCard.tsx'
import { Transcript } from './Transcript.tsx'
import { NavRail, type RailArea, canAdmin } from './NavRail.tsx'
import { BottomBar } from './BottomBar.tsx'
import { NotificationDrawer } from '../notifications/NotificationDrawer.tsx'
import { CriticalBanner } from '../notifications/CriticalBanner.tsx'
import { useNotificationWatch, useNotifications as useGeneralNotices } from '../notifications/useNotifications.ts'
import { TipLayer } from './TipLayer.tsx'
import { useAgentOptions, useSetAgentModel } from './agentModels.ts'
import { CommandPalette } from './CommandPalette.tsx'
import type { PaletteCmd } from '../lib/palette-items.ts'
import { usePaletteData } from './usePaletteData.ts'
import { closePalette, openPalette, usePaletteOpen } from '../lib/palette.ts'
import { pushRecent } from '../lib/recent.ts'
import { requestIntent } from '../lib/intent.ts'
import { setDensity, useDensity } from '../lib/density.ts'
import { toggleTheme, useTheme } from '../lib/theme.ts'

/** Còn việc dừng được dù lượt của bot đã xong: subagent đang chạy, hay mục tiêu đang chờ vòng kế. */
const hasRunningWork = (messages: Message[]) => messages.some((m) => m.blocks.some((b) => b.type === 'card' && (b.card.kind === 'subagent' || b.card.kind === 'goal') && b.card.state === 'running'))

const blocksText = (m: Message) => plainOf(m.blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n'))

/** Ngăn nổi (< 1280px): đóng lại khi đổi bot hoặc nhảy tới tin nhắn. Khớp mốc 1279px trong CSS. */
const panelOverlays = () => !!window.matchMedia?.('(max-width: 1279px)').matches

/** Hộp quản lý bot đang mở, vẽ ở Shell để mở được từ menu chuột phải lẫn ngăn bot. */
type ManagedBot = Awaited<ReturnType<Rpc['bots']['list']>>[number]
/** Giữ chính bot đang quản lý, không tìm lại trong danh sách: bots.remove lưu trữ trước rồi mới dọn, danh sách làm mới giữa chừng
 *  thì bot đã rời danh sách mà hộp xoá vẫn phải mở để hiện lỗi của bước sau. */
type Manage = { kind: 'delete' | 'duplicate'; bot: ManagedBot } | null
type Toast = { id: number; text: string; onUndo?: () => void; onDone: () => void }
/** Bot hay nhóm mở gần nhất trong phiên (/app/<bot> hay /app/g/<nhóm>): mục Bot trên dải dẫn về đây từ Hội thoại khách, Quản trị. */
let lastBotPath: string | null = null

export function Shell({ botId, groupId, inbox, admin, page, onSignedOut }: {
  botId: string | null; groupId?: string
  /** Hộp thư Hội thoại khách (/app/inbox): không chọn bot, không có thanh trên và ngăn bot. */
  inbox?: { threadId: string | null }
  /** Trang quản trị /admin trong khung chung (GĐ 7A). */
  admin?: AdminSection
  /** Trang riêng Lịch việc, Memory, Skills và Kết nối (GĐ 7 P1): không chọn bot, không có thanh trên và ngăn bot. */
  page?: AppPage
  onSignedOut?: () => void
}) {
  const rpc = useRpc()
  const auth = useAuth()
  const qc = useQueryClient()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}), refetchInterval: 15_000 })
  const sectionQueries = useQueries({ queries: (spaces.data ?? []).map((s) => ({ queryKey: ['sections', s.id], queryFn: () => rpc.sections.list({ spaceId: s.id }), refetchInterval: 15_000 })) })
  const sections = sectionQueries.flatMap((q) => q.data ?? [])
  const models = useQuery({ queryKey: ['models'], queryFn: () => rpc.models.list() })
  // Bot mặc định (Aris) không lưu trữ, không xoá được: menu ẩn hai mục đó.
  const onboarding = useQuery({ queryKey: ['onboarding'], queryFn: () => rpc.onboarding.get(), staleTime: Number.POSITIVE_INFINITY })
  const groups = useGroupLists((spaces.data ?? []).map((s) => s.id))
  const { group, thread: groupThread, status: groupStatus, retry: retryGroup } = useGroupPage(groupId ?? null)
  const [creating, setCreating] = useState(false)
  const [creatingGroup, setCreatingGroup] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importingTeam, setImportingTeam] = useState(false)
  const [exportingTeam, setExportingTeam] = useState(false)
  const [creatingSpace, setCreatingSpace] = useState(false)
  // Cột Cài đặt nhóm ở bên phải trang nhóm; nút trên thanh trên bật tắt.
  const [groupSettings, setGroupSettings] = useState(false)
  const [panelOpen, setPanelOpen] = useState(false)
  // NC20: chấm Cần xem ở Sidebar mở bot và tab Đánh giá; n tăng để bấm lại vẫn chuyển tab.
  const [panelTab, setPanelTab] = useState<{ tab: 'ratings'; n: number } | undefined>()
  // Cột phải: false là màn máy (mặc định khi bấm icon máy), true là linh vật và tên bot.
  const [botView, setBotView] = useState(false)
  const [settings, openSettings] = useSettingsParam()
  const notices = useGeneralNotices()
  useNotificationWatch()
  useEffect(() => { if (!panelOpen) setPanelTab(undefined) }, [panelOpen])
  const [noticesOpen, setNoticesOpen] = useState(false)
  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const [shareOpen, setShareOpen] = useState(false)
  // NC23b: khung Hỏi ngang nhớ bot đang mở; mở thì thay ngăn bot ở cột phải.
  const [sideFor, setSideFor] = useState<string | null>(null)
  // Mở ngăn bot thì khung Hỏi ngang nhường chỗ.
  const openPanel = () => { setSideFor(null); setPanelOpen(true) }
  // Mở Hỏi ngang thì ngăn bot nhường chỗ (đóng hẳn), để đóng khung không làm ngăn cũ hiện lại.
  const toggleSide = () => { if (!bot) return; if (sideFor === bot.id) { setSideFor(null); return } setPanelOpen(false); setSideFor(bot.id) }
  // biome-ignore lint/correctness/useExhaustiveDependencies: đổi bot hay sang trang khác thì đóng hộp chia sẻ
  useEffect(() => { setShareOpen(false) }, [botId, groupId, page?.kind])
  const [approvalsTick, setApprovalsTick] = useState(0)
  const [modelsTick, setModelsTick] = useState(0)
  const [historyTick, setHistoryTick] = useState(0)
  // /app tự chuyển sang bot đầu: người dùng chưa đổi bot, giữ nguyên hộp vừa mở.
  const autoOpened = useRef(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: đóng menu, hộp Bot mới và bỏ trả lời khi đổi bot, nhóm hay sang khu khác
  useEffect(() => { if (autoOpened.current) { autoOpened.current = false; return } if (panelOverlays() && !panelTabOf(location.search)) setPanelOpen(false); setReplyTo(null); setBotView(false); setGroupSettings(false); setCreating(false); closePalette() }, [botId, groupId, inbox?.threadId, !!inbox, !!admin, page?.kind])
  // Đăng xuất gỡ Shell (App về màn đăng nhập): quên đường dẫn để người sau trong cùng tab không nhận.
  useEffect(() => () => { lastBotPath = null }, [])
  useEffect(() => { if (!inbox && !admin && !page && (botId || groupId)) lastBotPath = botId ? `/app/${botId}` : `/app/g/${groupId}` }, [botId, groupId, inbox, admin, page])
  const { theme } = useTheme()
  // Bảng tìm nhanh ⌘K (GĐ 7 P2): phím tắt toàn cục; hộp thoại khác đang mở thì không mở chồng lên.
  const paletteOpen = usePaletteOpen()
  const pdata = usePaletteData(paletteOpen)
  const density = useDensity()
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'k') return
      if (document.querySelector('.cmdk')) { e.preventDefault(); closePalette(); return }
      if (document.querySelector('[role="dialog"], dialog[open]')) return
      e.preventDefault(); openPalette()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  // Gần đây: ghi chỗ vừa mở theo route (id sai rơi khỏi danh sách ở lần mở bảng sau).
  useEffect(() => { if (botId) pushRecent({ kind: 'bot', id: botId }) }, [botId])
  useEffect(() => { if (groupId) pushRecent({ kind: 'group', id: groupId }) }, [groupId])
  useEffect(() => { if (inbox?.threadId) pushRecent({ kind: 'guest', id: inbox.threadId }) }, [inbox?.threadId])
  const routineId = page?.kind === 'routines' ? page.id : null
  useEffect(() => { if (routineId) pushRecent({ kind: 'routine', id: routineId }) }, [routineId])
  const memId = page?.kind === 'memory' ? page.id : null, memScope = page?.kind === 'memory' ? page.scope : null
  useEffect(() => { if (memId && memScope) pushRecent({ kind: 'memory', id: memId, scope: memScope }) }, [memId, memScope])
  const onCommand = (c: PaletteCmd) => {
    if (c === 'new-bot') setCreating(true)
    else if (c === 'new-group') setCreatingGroup(true)
    else if (c === 'theme') toggleTheme()
    else if (c === 'density') setDensity(density === 'compact' ? 'normal' : 'compact')
    else if (c === 'new-routine') { requestIntent({ kind: 'new-routine' }); navigate('/app/routines') }
    else { requestIntent({ kind: 'new-skill' }); navigate('/app/skills/mine') }
  }
  const phone = useMedia(MQ.phone), float = useMedia(MQ.float), drawer = useMedia(MQ.drawer)
  const [query, setQuery] = useState('')
  // Điện thoại: màn danh sách hay màn chat. Mở /app (chưa chọn) là danh sách, kể cả sau khi tự chuyển sang bot đầu; mở thẳng /app/<bot> hay từ trang khác sang là chat.
  const [listOpen, setListOpen] = useState(() => !botId && !groupId)
  const sel = botId ?? groupId ?? null
  const bare = !sel && !inbox && !admin && !page
  // Cuộc chat riêng mở qua query (việc nền, chat mật, chat API, xem chat người khác) là ý muốn mở chat, kể cả khi bot không đổi.
  const search = useSearch()
  const threadQuery = /[?&](work|sealed|api|xem)=/.test(search) ? search : ''
  const prevSel = useRef({ sel, bare, threadQuery })
  // Lùi, tới bằng trình duyệt thì giữ màn đang nhớ. Nhớ đúng địa chỉ vừa lùi tới, vì lùi giữa hai trang không chạy effect dưới. Pha capture để biết trước khi route.ts vẽ lại.
  const popped = useRef<string | null>(null)
  useEffect(() => {
    const onPop = () => { popped.current = location.pathname + location.search }
    window.addEventListener('popstate', onPop, true)
    return () => window.removeEventListener('popstate', onPop, true)
  }, [])
  useEffect(() => {
    const prev = prevSel.current
    prevSel.current = { sel, bare, threadQuery }
    const back = popped.current === location.pathname + location.search
    popped.current = null
    const fromPage = !prev.sel && !prev.bare
    if (bare) setListOpen(true)
    else if (sel && sel !== prev.sel && (fromPage ? !back : !!prev.sel)) setListOpen(false)
    else if (threadQuery && threadQuery !== prev.threadQuery && !back) setListOpen(false)
  }, [sel, bare, threadQuery])
  // Link tới một tin (Xem ở lịch sử chạy trên trang Lịch việc: navigate rồi phát hashchange #msg-…) thì sang chat, kể cả khi trước đó chưa chọn bot.
  useEffect(() => {
    const onHash = () => { if (location.hash.startsWith('#msg-')) setListOpen(false) }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  // Chỉ khi vẫn ở /app: cùng lần commit, chuyển ?settings= cũ (useSettingsParam) có thể đã đưa sang trang riêng mà closure ở đây chưa biết.
  useEffect(() => { if (!botId && !groupId && !inbox && !admin && !page && bots.data?.[0] && /^\/app\/?$/.test(location.pathname)) { autoOpened.current = true; navigate(`/app/${bots.data[0].id}${location.search}`) } }, [botId, groupId, inbox, admin, page, bots.data])
  const bot = bots.data?.find((b) => b.id === botId)
  // Vào chat riêng thì bảo máy chủ mở sẵn runner để tin đầu đỡ chờ; lỗi thì thôi, gửi tin vẫn tự mở.
  const prewarmId = !groupId && !inbox && !admin && !page ? botId : undefined
  useEffect(() => { if (prewarmId) void (async () => rpc.threads.prewarm({ botId: prewarmId }))().catch(() => {}) }, [prewarmId])
  // NC20: ?tab=ratings (chấm Cần xem ở Sidebar) mở ngăn phải ở tab Đánh giá rồi xoá query; khai báo sau effect trên để thắng việc đóng ngăn nổi.
  const tabQuery = panelTabOf(useSearch())
  // biome-ignore lint/correctness/useExhaustiveDependencies: chạy khi query hay bot đổi
  useEffect(() => {
    if (!tabQuery || !bot) return
    if (bot.canManage) { setBotView(false); openPanel(); setPanelTab((t) => ({ tab: 'ratings', n: (t?.n ?? 0) + 1 })); setListOpen(false) }
    replaceRoute(location.pathname + searchWithoutTab())
  }, [tabQuery, bot?.id, !!bot])
  // Màn không thấy bot: về Aris của người xem, chưa biết thì về bot đầu danh sách.
  const homeBot = bots.data?.find((b) => b.id === onboarding.data?.arisBotId) ?? bots.data?.[0]
  // ?xem=<userId>: quản trị đang xem thread của người đó với bot này, chỉ đọc. Sang bot khác thì bỏ, không mang người đang xem theo.
  const xem = useViewUser()
  // ?api=<threadId> (NC11): hội thoại do khoá API của chính người xem tạo; xem và duyệt thẻ, không nhắn. Sang bot khác thì bỏ.
  const apiView = useApiView()
  // ?sealed=<threadId> (GĐ 3 đợt 4): cuộc mật của chính người xem với bot này. Sang bot khác thì bỏ.
  const sealedView = useSealedView()
  // ?work=<threadId> (GĐ 4): cuộc chat việc nền của chính người xem với bot này.
  const workView = useWorkView()
  const prevBotId = useRef(botId)
  const prevView = useRef({ xem, apiView, sealedView, workView })
  useEffect(() => {
    // Sang bot khác: chỉ bỏ `xem`/`api`/`sealed` còn sót từ URL trước (cùng giá trị); cái có sẵn trong URL đích (kết quả tìm ⌘K) và hash giữ nguyên.
    if (prevBotId.current !== botId) {
      const drop = [...(xem && xem === prevView.current.xem ? ['xem'] : []), ...(apiView && apiView === prevView.current.apiView ? ['api'] : []), ...(sealedView && sealedView === prevView.current.sealedView ? ['sealed'] : []), ...(workView && workView === prevView.current.workView ? ['work'] : [])]
      if (drop.length) replaceRoute(location.pathname + searchWithout(location.search, drop) + location.hash)
    }
    prevBotId.current = botId
    prevView.current = { xem, apiView, sealedView, workView }
  }, [botId, xem, apiView, sealedView, workView])
  const sealedThreadId = bot ? sealedView : null
  const workThreadId = bot && !sealedThreadId ? workView : null
  const apiThreadId = bot && !sealedThreadId && !workThreadId ? apiView : null
  const viewUserId = bot && !apiThreadId && !sealedThreadId && !workThreadId ? xem : null
  /** Đích của gửi và dừng: rỗng là thread thường của mình. */
  const target = sealedThreadId ? { sealedThreadId } : workThreadId ? { workThreadId } : {}
  // Đổi qua lại cuộc mật thì bỏ trả lời và đóng hộp chia sẻ của chat kia.
  // biome-ignore lint/correctness/useExhaustiveDependencies: chỉ khi đổi cuộc
  useEffect(() => { setReplyTo(null); setShareOpen(false) }, [sealedThreadId, workThreadId])
  const openSealed = async () => {
    if (!bot) return
    const from = location.pathname
    try {
      const r = await rpc.threads.sealed.open({ botId: bot.id })
      if (location.pathname === from) navigate(`/app/${bot.id}?sealed=${encodeURIComponent(r.threadId)}`)
    } catch (e) { showToast({ text: (e as Error).message }) }
  }
  const viewing = !!viewUserId
  const backToMine = () => { if (bot) navigate(`/app/${bot.id}${searchWithoutView()}`) }
  /** Một đường Dừng cho nút trong khung nhắn và nút trên thẻ mục tiêu. */
  const stopBot = () => { if (bot) void rpc.threads.stop({ botId: bot.id, ...target }) }
  const skipModel = (runId: string) => { if (bot) void rpc.threads.skipModel({ botId: bot.id, runId }) }
  const space = spaces.data?.find((s) => s.id === (group?.spaceId ?? bot?.spaceId))
  // NC16: nháp của bot (chỉ người điều khiển). Có nháp thì mở ngăn bot ở chế độ nháp và thay vùng chat bằng khung Chạy thử; ✕ đóng khung, nháp vẫn còn.
  const draftQ = useQuery({ queryKey: draftKey(bot?.id ?? ''), queryFn: () => rpc.bots.draft.get({ botId: bot!.id }), enabled: !!bot?.canManage && !group, retry: false })
  const draft = draftQ.data ?? null
  const [draftOpen, setDraftOpen] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: mở khi nháp xuất hiện hoặc đổi sang bot khác đã có nháp, đóng khi nháp mất
  useEffect(() => { setDraftOpen(!!draft); if (draft && !phone && !panelOverlays()) openPanel() }, [bot?.id, !!draft])
  const agentOptions = useAgentOptions(bot?.spaceId)
  const setAgent = useSetAgentModel(bot?.id)
  const onThreadEvent = useNotifications(bots.data, bot?.id ?? null)
  // Mục "Thread của người khác" ở ngăn bot: số tin, thẻ chờ làm mới khi mở ngăn và khi thread đang xem có tin mới.
  const refreshPeople = () => { if (bot) void qc.invalidateQueries({ queryKey: ['thread-people', bot.id] }) }
  // biome-ignore lint/correctness/useExhaustiveDependencies: chỉ làm mới lúc ngăn mở ra hoặc đổi bot
  useEffect(() => { if (panelOpen) refreshPeople() }, [panelOpen, bot?.id])
  // Thread người khác: không báo thông báo cho người xem, việc đó là của người của thread.
  const onViewEvent = (e: ProductEventT) => { if (e.type === 'run.cost') void qc.invalidateQueries({ queryKey: ['run-costs'] }); if (e.type === 'thread.message.created' || e.type === 'thread.message.updated') refreshPeople() }
  // NC15b: run.cost làm tươi dòng chi phí của lượt (khớp theo tiền tố ['run-costs']).
  // NC17: lượt xong thì đồng hồ ngữ cảnh đọc lại (khoá cũ còn tươi nên không tự tải lại).
  const TURN_END = ['run.cost', 'run.completed', 'run.cancelled', 'run.failed']
  const onOwnEvent = (e: ProductEventT) => {
    if (e.type === 'run.cost') void qc.invalidateQueries({ queryKey: ['run-costs'] })
    if (TURN_END.includes(e.type)) void qc.invalidateQueries({ queryKey: ['thread-context'] })
    onThreadEvent(e, sealedThreadId)
  }
  const thread = useThread(bot?.id ?? null, viewing || apiThreadId || workThreadId ? onViewEvent : onOwnEvent, viewUserId, apiThreadId, null, sealedThreadId, workThreadId)
  const usageMonth = useQuery({ queryKey: ['usage-month'], queryFn: () => rpc.usage.month({}) })
  const budgetMoney = usageMonth.data?.money
  const runIds = [...new Set(thread.messages.flatMap((m) => (m.role === 'bot' && m.runId ? [m.runId] : [])))].slice(-200)
  const runCostQ = useQuery({
    queryKey: ['run-costs', thread.threadId, runIds.join(',')], enabled: !!thread.threadId && runIds.length > 0,
    queryFn: () => rpc.threads.runCosts({ threadId: thread.threadId!, runIds }),
  })
  const runCosts = useMemo(() => new Map((runCostQ.data?.costs ?? []).map((c) => [c.runId, c.cost])), [runCostQ.data])
  const canRaiseCard = (c: { scope: string; scopeId: string }) => canRaiseBudget({ role: me.data?.role, meId: me.data?.user.id, botId: bot?.id, botOwnerId: bot?.ownerId }, c)
  // Skill bot thấy, cho chip `/tên` trong tin đã gửi; tải lại khi bot vừa lưu skill trong thread.
  const savedCount = thread.messages.filter((m) => m.blocks.some((b) => b.type === 'card' && (b.card as { kind?: string }).kind === 'skill_saved')).length
  const botSkills = useBotSkills(bot?.id, true, savedCount)
  // Bot vừa lưu skill: ngăn bot → Skills (danh sách được gán, số skill đang dùng) tải lại.
  // biome-ignore lint/correctness/useExhaustiveDependencies: chỉ khi số thẻ skill_saved đổi
  useEffect(() => { if (bot && savedCount > 0) void qc.invalidateQueries({ queryKey: ['bot-skills', bot.id] }) }, [savedCount])
  const unread = (bots.data ?? []).reduce((n, b) => n + b.unread, 0) + groups.reduce((n, g) => n + g.unread, 0)
  useEffect(() => { document.title = tabTitle(unread); return () => { document.title = tabTitle(0) } }, [unread])
  // Chuỗi model của bot đang mở: bộ chọn ở thanh trên và câu "chưa trả lời được" dùng chung với khối Model trong ngăn bot.
  const botModels = useBotModels(bot?.id)
  const chainRows = botModels.data?.chain ?? []
  // NC17: đồng hồ ngữ cảnh của phiên đang mở; đọc lại khi lượt xong hoặc có vạch chia mới.
  const ownChat = !!bot && !viewing && !apiThreadId && !sealedThreadId && !workThreadId && bot.engine !== 'agent'
  // NC23a: chia sẻ không loại bot engine agent; cần thread bot của mình, không chỉ đọc, không api, và tổ chức đang bật chatShare.
  // NC23b: Hỏi ngang chỉ ở chat riêng của chính người xem (không nhóm, không chỉ đọc, không bot CLI).
  const canSide = ownChat && !group
  const sideOpen = canSide && !!bot && sideFor === bot.id
  const side = useSideChat(bot?.id ?? null, sideOpen)
  const canShare = !!bot && !viewing && !apiThreadId && !sealedThreadId && !workThreadId && !!me.data?.chatShare
  const canSeal = !!bot && !group && !viewing && !apiThreadId && !workThreadId && bot.engine !== 'agent'
  let lastDivider: string | null = null
  for (let i = thread.messages.length - 1; i >= 0 && !lastDivider; i--) {
    const m = thread.messages[i]
    if (m.role === 'system' && m.blocks.some((b) => b.type === 'card' && (b as { card: { kind?: string } }).card.kind === 'session_divider')) lastDivider = m.id
  }
  const ctxQ = useQuery({ queryKey: ['thread-context', bot?.id, thread.activeRunId ?? null, lastDivider], queryFn: () => rpc.threads.context({ botId: bot?.id ?? '' }), enabled: ownChat })
  const apv = useQuery({ queryKey: ['approvals', bot?.id], queryFn: () => rpc.approvals.get({ botId: bot!.id }), enabled: !!bot })
  const mode = apv.data && effectiveLabel(apv.data)

  // Đánh dấu đã đọc khi luồng đang mở có tin mới và tab đang hiển thị. Đang xem thread người khác thì không: mốc đã đọc là của thread mình.
  useMarkRead(viewing || apiThreadId || sealedThreadId || workThreadId ? null : bot?.id ?? null, thread.messages.at(-1)?.seq ?? 0, (botId, seq) =>
    rpc.threads.markRead({ botId, seq }).then(() => qc.invalidateQueries({ queryKey: ['bots'] })))

  const patch = useMutation({
    mutationFn: (p: Record<string, unknown>) => rpc.bots.update({ id: bot!.id, patch: p }),
    // Tải lại cả khi lỗi: công tắc và các trường khác phải khớp máy chủ. Đổi model có thể đổi chỗ trong chuỗi.
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: ['bots'] }), qc.invalidateQueries({ queryKey: ['bot-models'] })]),
  })
  const create = useMutation({
    mutationFn: (v: { spaceId: string; name: string; mascot: Mascot }) => rpc.bots.create(v),
    onSuccess: (b) => { setCreating(false); void qc.invalidateQueries({ queryKey: ['bots'] }); navigate(`/app/${b.id}`) },
  })

  const [rosterError, setRosterError] = useState<string | null>(null)
  useEffect(() => { if (!rosterError) return; const t = setTimeout(() => setRosterError(null), 6000); return () => clearTimeout(t) }, [rosterError])
  const refreshRoster = () => Promise.all([qc.invalidateQueries({ queryKey: ['bots'] }), qc.invalidateQueries({ queryKey: ['sections'] })])
  // Menu ở thanh trên đóng ngay khi chọn nên lỗi phải báo ở đây; cột cài đặt tự hiện lỗi của nó.
  const patchFromMenu = (p: Record<string, unknown>) => patch.mutate(p, { onError: (e) => setRosterError((e as Error).message) })
  // Lỗi quyền, trùng tên là đường dùng bình thường: báo ngắn rồi làm mới để danh sách khớp máy chủ.
  const rosterAction = (fn: () => Promise<unknown>) => { setRosterError(null); void fn().catch((e: Error) => setRosterError(e.message)).finally(refreshRoster) }
  const moveBot = (id: string, sectionId: string | null) => rosterAction(() => rpc.bots.setSection({ id, sectionId }))
  const createSectionFor = (id: string, name: string) => {
    const b = bots.data?.find((x) => x.id === id)
    if (b) rosterAction(async () => { const s = await rpc.sections.create({ spaceId: b.spaceId, name }); await rpc.bots.setSection({ id, sectionId: s.id }) })
  }

  // Nhân bản, lưu trữ, xoá bot từ menu chuột phải hay ngăn bot.
  const [manage, setManage] = useState<Manage>(null)
  const [toast, setToast] = useState<Toast | null>(null)
  const showToast = (t: Omit<Toast, 'id' | 'onDone'>) => setToast({ ...t, id: Date.now(), onDone: () => setToast(null) })
  // Lời gọi Phiên mới chờ ghi chú bàn giao (tới ~20 giây): nút khoá trong lúc đó để không bấm chồng.
  const [newSessionPending, setNewSessionPending] = useState(false)
  const newSession = async () => {
    if (!bot || newSessionPending) return
    setNewSessionPending(true)
    try { await rpc.threads.newSession({ botId: bot.id }) } catch (e) {
      showToast({ text: (e as { code?: string }).code === 'CONFLICT' ? 'Bot đang chạy, đợi xong rồi mở phiên mới.' : (e as Error).message })
    } finally { setNewSessionPending(false) }
  }
  // ['archived'] là danh sách bot và nhóm lưu trữ ở Cài đặt → Đã lưu trữ.
  const refreshAfterManage = () => Promise.all([qc.invalidateQueries({ queryKey: ['bots'] }), qc.invalidateQueries({ queryKey: ['groups'] }), qc.invalidateQueries({ queryKey: ['archived'] })])
  /** Bot vừa lưu trữ hay xoá đang mở thì sang bot kế. Gọi sau khi danh sách đã làm mới, và bỏ hẳn id đó ra,
   *  để hiệu ứng "mở bot đầu" không bật ngược lại bot vừa đi khi nó đứng đầu danh sách cũ. */
  const leaveIfOpen = (id: string) => {
    if (id !== botId) return
    const next = qc.getQueryData<NonNullable<typeof bots.data>>(['bots'])?.find((b) => b.id !== id)
    navigate(next ? `/app/${next.id}${location.search}` : `/app${location.search}`)
  }
  const restoreBot = (id: string, name: string) => {
    // Tên cũ đã có bot khác dùng thì máy chủ thêm số: báo tên mới để người tìm được bot.
    void rpc.bots.restore({ id }).then((r) => { if (r.name !== name) showToast({ text: `Đã khôi phục với tên ${r.name}` }) })
      .catch((e: Error) => showToast({ text: e.message })).finally(refreshAfterManage)
  }
  const archiveBot = async (id: string) => {
    const name = bots.data?.find((b) => b.id === id)?.name ?? 'bot'
    try { await rpc.bots.archive({ id }) } catch (e) { showToast({ text: (e as Error).message }); return }
    await refreshAfterManage()
    leaveIfOpen(id)
    showToast({ text: `Đã lưu trữ ${name}`, onUndo: () => restoreBot(id, name) })
  }
  const openManage = (kind: 'delete' | 'duplicate', id: string) => {
    const b = bots.data?.find((x) => x.id === id)
    if (b) setManage({ kind, bot: b })
  }
  const openDuplicate = (id: string) => openManage('duplicate', id)
  const manageBot = manage?.bot
  const manageSpace = manageBot && spaces.data?.find((s) => s.id === manageBot.spaceId)

  /** Mỗi thao tác của cột Cài đặt nhóm: gọi API rồi làm mới nhóm (dù lỗi); thêm gỡ bot làm mới cả bot vì assignedBy và running có thể đổi. */
  const groupUpdate = async (p: { name?: string; mainBotId?: string; addBotIds?: string[]; removeBotIds?: string[]; autoReply?: { botId: string; on: boolean } }, refreshBots = false) => {
    if (!group) return
    try { await rpc.groups.update({ id: group.id, ...p }) } finally {
      await Promise.all([qc.invalidateQueries({ queryKey: ['groups'] }), qc.invalidateQueries({ queryKey: ['group', group.id] }), refreshBots && qc.invalidateQueries({ queryKey: ['bots'] })])
    }
  }
  // Cột phải chỉ chiếm chỗ khi thật có gì để vẽ: ngăn bot ở chat riêng, Cài đặt nhóm ở trang nhóm.
  const showGroupSettings = !!group && groupSettings
  const rightOpen = !inbox && !admin && !page && (showGroupSettings || (!group && !!bot && (panelOpen || sideOpen)))
  // Luôn hỏi (mọi màn) để thanh trái có số hội thoại chưa đọc và thông báo trình duyệt chạy.
  const inboxSummary = useInboxSummary(inbox?.threadId ?? null)
  // App desktop: số việc chờ (tin chưa đọc + hội thoại khách cần người + bot chờ duyệt) lên huy hiệu Dock/thanh tác vụ.
  const inboxOn = !!inboxSummary?.show && !inboxSummary.off
  const needs = inboxOn ? inboxSummary.needs : 0
  const waitingBots = (bots.data ?? []).filter((b) => b.waiting).length
  const waiting = waitingCount({ unread, needs, waitingBots })
  useEffect(() => { desktop()?.setBadge(waiting) }, [waiting])

  // Đang mở đúng dạng đó thì đóng cột; khác dạng thì đổi dạng, không đóng.
  const showPanel = (asBot: boolean) => {
    if (!sideOpen && panelOpen && botView === asBot) { setPanelOpen(false); return }
    setBotView(asBot)
    openPanel()
  }

  // GĐ1: thiết bị đang bật thông báo đẩy được gắn với tài khoản đang đăng nhập.
  useEffect(() => { void syncPush(rpc).catch(() => {}) }, [rpc])

  // Gỡ thiết bị trước khi hết phiên; hỏng thì vẫn đăng xuất.
  const signOut = async () => { await disablePush(rpc).catch(() => {}); await auth.signOut(); qc.clear(); resetVoiceList(); clearApprovalDrafts(); clearKept(); if (onSignedOut) onSignedOut(); else navigate('/sign-in') }
  const closeRight = () => { setPanelOpen(false); setGroupSettings(false); setSideFor(null) }
  const area: RailArea = admin ? 'admin' : inbox ? 'inbox' : page ? (page.kind === 'app' ? 'apps' : page.kind === 'table' ? 'tables' : page.kind === 'workflow' ? 'workflows' : page.kind) : 'bot'
  // 1024–1279 và hẹp hơn: ngăn chi tiết trượt đè có lớp tối.
  const floatOpen = float && rightOpen
  const listScreen = phone && (inbox ? !inbox.threadId : admin ? false : page ? pageListScreen(page) : listOpen)
  // 768–1023: cột danh sách trượt ra từ sau thanh icon; chưa chọn hội thoại khách thì mở sẵn.
  const nothingPicked = !!inbox && !inbox.threadId
  const [listDrawer, setListDrawer] = useState(nothingPicked)
  // biome-ignore lint/correctness/useExhaustiveDependencies: đổi màn thì đóng (hay mở sẵn) cột trượt
  useEffect(() => { setListDrawer(nothingPicked) }, [botId, groupId, inbox?.threadId, !!inbox, admin, page?.kind, JSON.stringify(page)])
  const drawerOpen = drawer && listDrawer
  const focusList = useRef(false)
  useEffect(() => {
    if (!drawerOpen) return
    const opener = document.activeElement as HTMLElement | null
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (document.querySelector('[role="menu"], [role="listbox"], [aria-modal="true"], dialog[open]')) return
      e.preventDefault(); setListDrawer(false)
    }
    window.addEventListener('keydown', key)
    // Mở bằng nút thì vào luôn cột; cột tự mở ở hộp thư thì không giành con trỏ.
    if (focusList.current) { focusList.current = false; document.querySelector<HTMLElement>('.shell-sheet :is(.sidebar, .pg-col, .ib-list, .adm-side) :is(input, a, button)')?.focus() }
    return () => { window.removeEventListener('keydown', key); if (opener?.isConnected && opener !== document.body) opener.focus() }
  }, [drawerOpen])
  // Chọn một mục trong cột trượt thì đóng cột (bấm lại mục đang mở cũng vậy).
  const closeOnListLink = (e: React.MouseEvent) => {
    // Giữ lâu trên dòng mở menu trong cột; cú bấm sinh ra lúc nhấc tay không được đóng cột (menu nằm trong cột).
    if (document.querySelector('.float-menu')) return
    const hit = (e.target as Element).closest('a[href], button')
    if (hit?.matches('a') && hit.closest('.sidebar, .pg-col, .ib-list, .adm-side')) setListDrawer(false)
  }
  // Ngăn chi tiết nổi đóng bằng Esc (trừ khi trong ngăn còn menu đang mở, hay có hộp thoại phía trên) và trả focus về nút đã mở.
  // biome-ignore lint/correctness/useExhaustiveDependencies: closeRight chỉ gọi các setter, không đổi theo render
  useEffect(() => {
    if (!floatOpen) return
    const opener = document.activeElement as HTMLElement | null
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (document.querySelector('.work > .panel :is([role="menu"], [role="listbox"]), [aria-modal="true"], dialog[open]')) return
      e.preventDefault(); closeRight()
    }
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('keydown', key); if (opener?.isConnected && opener !== document.body) opener.focus() }
  }, [floatOpen])
  // GĐ 1: số ở hộp "Chờ bạn"; useNotificationWatch hỏi lại ngay khi có thay đổi, không đợi nhịp 60 giây.
  const waitingBox = useQuery({ queryKey: ['waiting', 'count'], queryFn: () => rpc.waiting.count(), refetchInterval: 60_000, retry: 1 })
  const rail = {
    waiting: waitingBox.data?.count,
    area, arisBotId: onboarding.data?.arisBotId, botPath: area === 'bot' ? undefined : lastBotPath ?? undefined, inbox: inboxOn ? { needs: inboxSummary.needs } : null,
    role: me.data?.role, me: me.data?.user, theme, onToggleTheme: toggleTheme,
    notices: notices.count, noticesOpen, onNotices: () => setNoticesOpen((v) => !v),
    onSettings: openSettings, onSignOut: () => { void signOut() },
  }
  const spaceName = space?.name ?? spaces.data?.[0]?.name ?? ''

  return (
    <div className="app" data-panel-open={rightOpen || undefined} data-panel-float={floatOpen || undefined} data-phone-list={listScreen || undefined} data-list-drawer={drawerOpen || undefined}
      onClickCapture={drawerOpen ? closeOnListLink : undefined}>
      {!phone && <NavRail {...rail} listOpen={drawerOpen} onList={drawer ? () => { focusList.current = !listDrawer; setListDrawer(!listDrawer) } : undefined} />}
      <DesktopUpdate />
      <div className="shell-sheet">
        {admin ? <AdminPage section={admin} /> : inbox ? <Inbox threadId={inbox.threadId} /> : page ? (page.kind === 'routines' ? <RoutinesPage id={page.id} /> : page.kind === 'memory' ? <MemoryPage scope={page.scope} id={page.id} /> : page.kind === 'kb' ? <KnowledgePage collectionId={page.collectionId} sourceId={page.sourceId} sub={page.sub} /> : page.kind === 'today' ? <TodayPage /> : page.kind === 'waiting' ? <WaitingPage /> : page.kind === 'apps' ? <AppsPage /> : page.kind === 'tables' ? <TablesPage /> : page.kind === 'workflows' ? <WorkflowsPage /> : page.kind === 'workflow' ? <WorkflowPage key={page.id} id={page.id} tab={page.tab} runId={page.runId} /> : page.kind === 'table' ? <TablePage key={page.tableId} tableId={page.tableId} viewId={page.viewId} rowId={page.rowId} /> : page.kind === 'app' ? <AppDetailPage pageId={page.pageId} tab={page.tab} /> : <SkillsPage section={page.section} />) : (<>
          <Sidebar spaces={spaces.data ?? []} bots={bots.data ?? []} sections={sections} activeId={bot?.id ?? null}
            runningBotId={thread.activeRunId && !viewing ? bot?.id ?? null : null} me={me.data?.user}
            groups={groups} activeGroupId={groupId ?? null} onCreateGroup={() => setCreatingGroup(true)} onImport={() => setImporting(true)} onImportTeam={() => setImportingTeam(true)} onExportTeam={() => setExportingTeam(true)} onCreateSpace={() => setCreatingSpace(true)}
            onCreate={() => setCreating(true)} onMove={moveBot} onCreateSection={createSectionFor}
            arisBotId={onboarding.data?.arisBotId} onArchive={(id) => { void archiveBot(id) }} onDelete={(id) => openManage('delete', id)} onDuplicate={openDuplicate} toast={toast}
            onRenameSection={(id, name) => rosterAction(() => rpc.sections.rename({ id, name }))}
            onRemoveSection={(id) => rosterAction(() => rpc.sections.remove({ id }))}
            onPin={(id, pinned) => { void rpc.bots.pin({ id, pinned }).then(() => qc.invalidateQueries({ queryKey: ['bots'] })) }}
            query={query} onQuery={setQuery} spaceName={spaceName} onSpaces={() => openSettings('spaces')}
            onPick={() => setListOpen(false)} title={phone ? 'Bot' : undefined} />
      <TopBar bot={bot} spaceName={space?.name ?? ''} viewing={viewing ? thread.person?.name : undefined}
        group={group} groupSettingsOpen={groupSettings} onGroupSettings={group ? () => setGroupSettings(!groupSettings) : undefined}
        onBack={() => setListOpen(true)}
        panelOpen={panelOpen && !botView} onPanel={bot ? () => showPanel(false) : undefined}
        botOpen={panelOpen && botView} onBot={bot ? () => showPanel(true) : undefined}
        onNewSession={ownChat ? () => { void newSession() } : undefined} newSessionBusy={!!thread.activeRunId || newSessionPending}
        sealedOpen={!!sealedThreadId}
        onSealed={canSeal ? () => { if (sealedThreadId) backToMine(); else void openSealed() } : undefined}
        onShare={canShare ? () => setShareOpen(true) : undefined}
        onSide={canSide ? toggleSide : undefined} sideOpen={sideOpen}
        approvalMode={mode} onApprovals={() => { openPanel(); setApprovalsTick((n) => n + 1) }}
        models={bot ? {
          creds: models.data ?? [], spaceId: bot.spaceId, shared: !space?.isPersonal && (models.data ?? []).length > 0, value: bot.modelProvider && bot.modelId ? `${bot.modelProvider}/${bot.modelId}` : '',
          onChange: (cred, model) => patchFromMenu({ modelProvider: cred, modelId: model }), onManage: () => openSettings('models'),
          agent: bot.engine === 'agent' && bot.agent && bot.agentComputerId && bot.agentModel ? { agent: bot.agent, computerId: bot.agentComputerId, model: bot.agentModel } : null, agentOptions, onAgent: (o) => setAgent.mutate(o),
          thinking: (bot.thinking ?? null) as 'off' | 'high' | 'max' | null, onThinking: (level) => patchFromMenu({ thinking: level }),
          chain: chainRows.flatMap((r) => (r.credentialId ? [`${r.credentialId}/${r.modelId}`] : [])), botName: bot.name,
        } : undefined} />
      {shareOpen && canShare && bot && <ShareDialog key={bot.id} botId={bot.id} botName={bot.name} onClose={() => setShareOpen(false)} />}
      <main className="work">
        <MsgGoneToast n={thread.anchorGone} />
        <MsgGoneToast n={groupThread.anchorGone} />
        <CriticalBanner />
        {group ? <GroupView group={group} thread={groupThread} meId={me.data?.user.id} /> : bot && draft && draftOpen && !sealedThreadId && !workThreadId ? (
          <section className="chat" style={{ ['--bot' as string]: mascotColor(bot.mascot) }} aria-label={`Chạy thử nháp của ${bot.name}`}>
            <BotTryPanel bot={bot} draft={draft} meId={me.data?.user.id} onClose={() => setDraftOpen(false)} />
          </section>
        ) : bot ? (
          <section className="chat" style={{ ['--bot' as string]: mascotColor(bot.mascot) }} aria-label={`Trò chuyện với ${bot.name}`}>
            {sealedThreadId && !(thread.error && !thread.loaded) && <SealedNotice key={`notice:${sealedThreadId}`} botId={bot.id} threadId={sealedThreadId} onBack={backToMine} onDeleted={backToMine} />}
            {workThreadId && <WorkNotice key={`work:${workThreadId}`} botId={bot.id} threadId={workThreadId} onBack={backToMine} />}
            <ThreadAccess.Provider value={{ readOnly: viewing, personName: thread.person?.name ?? null, canControl: !!bot.canManage }}>
              {/* Không xem được thread đó: câu lỗi nằm ở dải dưới, không lặp trong khung tin. Chỉ đọc thì không có đường gửi, Dừng, trả lời. */}
              {(viewing || sealedThreadId) && thread.error && !thread.loaded ? <div className="transcript" /> : (
                <FileStates messages={thread.messages}>
                  <Transcript botName={bot.name} botMascot={bot.mascot} state={thread} meId={me.data?.user.id} skills={botSkills}
                    sealed={!!sealedThreadId}
                    menu={apiThreadId || sealedThreadId || workThreadId ? undefined : { botId: bot.id, canFork: ownChat, canRoutine: !!bot.canManage }}
                    money={budgetMoney} runCosts={runCosts} canRaiseBudget={canRaiseCard}
                    onRaiseBudget={(c) => (!isBudgetAdmin(me.data?.role) && canRaiseCard(c) ? () => { openPanel(); setModelsTick((n) => n + 1) } : undefined)}
                    creds={models.data} agentBot={bot.engine === 'agent'} onEditModels={() => { openPanel(); setModelsTick((n) => n + 1) }}
                    onBotHistory={() => { openPanel(); setHistoryTick((n) => n + 1) }} onOpenBotPanel={() => openPanel()}
                    {...(apiThreadId || sealedThreadId || workThreadId ? {} : {
                      // NC20: người quản lý xem thread người khác cũng chấm được (rate nhận userId); nhưng không có đường gửi, Dừng, trả lời.
                      onRate: async (id: string, value: 1 | -1 | null, comment?: string) => {
                        const r = await rpc.threads.rate({ botId: bot.id, messageId: id, value, comment, ...(viewUserId ? { userId: viewUserId } : {}) })
                        thread.localRating(id, r.rating)
                        return r.rating
                      },
                    })}
                    {...(viewing || apiThreadId ? {} : {
                      onStop: stopBot, onReply: setReplyTo,
                      onChoose: (text: string) => { void rpc.threads.send({ botId: bot.id, text, clientNonce: crypto.randomUUID(), ...target }) },
                      // Cuộc mật chỉ có một model (không Đổi AI) và không thả cảm xúc.
                      ...(sealedThreadId || workThreadId ? {} : {
                        onSkipModel: skipModel,
                        onReact: (id: string, emoji: string, on: boolean) => { void rpc.threads.react({ botId: bot.id, messageId: id, emoji: emoji as never, on }) },
                      }),
                    })} />
                </FileStates>
              )}
            </ThreadAccess.Provider>
            {chainRows.length > 0 && !chainRows.some((r) => r.usable) && (
              <p className="finding warn chat-note"><span className="dot" /><span><b>{bot.name} chưa trả lời được.</b> {chainRows.some((r) => r.offLabel) ? 'Công ty đã tắt nhà cung cấp riêng. Chọn một model của công ty để tiếp tục.' : 'Không còn model nào dùng được. Chọn model khác để tiếp tục.'}</span></p>
            )}
            {viewing ? (thread.error && !thread.loaded
              ? (
                <div className="composer-wrap"><div className="readonly-bar" role="alert">
                  <span className="readonly-text">{thread.error}</span>
                  <button type="button" className="readonly-back" onClick={backToMine}>Về thread của tôi</button>
                </div></div>
              )
              : thread.person && <ReadOnlyBar personName={thread.person.name} botName={bot.name} onBack={backToMine} />
            ) : apiThreadId ? (
              <div className="composer-wrap"><div className="readonly-bar">
                <span className="readonly-text" role={thread.error && !thread.loaded ? 'alert' : undefined}>{thread.error && !thread.loaded ? thread.error : 'Hội thoại này do khoá API tạo. Anh xem và duyệt ở đây; muốn nói tiếp thì gọi lại API với conversationId này.'}</span>
                <button type="button" className="readonly-back" onClick={backToMine}>Về chat của tôi</button>
              </div></div>
            ) : sealedThreadId && thread.error && !thread.loaded ? (
              <div className="composer-wrap"><div className="readonly-bar" role="alert">
                <span className="readonly-text">Không mở được cuộc trò chuyện mật này. Có thể nó đã bị xoá.</span>
                <button type="button" className="readonly-back" onClick={backToMine}>Về chat thường</button>
              </div></div>
            ) : <Composer key={sealedThreadId ?? workThreadId ?? 'own'} sealed={!!sealedThreadId} botId={bot.id} botName={bot.name} running={!!thread.activeRunId} stoppable={!!thread.activeRunId || hasRunningWork(thread.messages)}
              replyTo={replyTo && { id: replyTo.id, who: replyTo.role === 'user' ? 'bạn' : bot.name, text: blocksText(replyTo).slice(0, 80) }}
              onCancelReply={() => setReplyTo(null)}
              upload={sealedThreadId || workThreadId ? undefined : (f, o) => uploadFile(bot.id, f, o)}
              onSend={async (text, ids) => { await rpc.threads.send({ botId: bot.id, text, clientNonce: crypto.randomUUID(), replyToId: replyTo?.id, fileIds: ids.length ? ids : undefined, ...target }); setReplyTo(null) }}
              gauge={ownChat ? <ContextGauge gauge={ctxQ.data?.gauge ?? null} sessionStartedAt={ctxQ.data?.sessionStartedAt ?? null} busy={!!thread.activeRunId || newSessionPending} onNewSession={() => { void newSession() }} /> : undefined}
              notice={ownChat ? <GaugeNotice gauge={ctxQ.data?.gauge ?? null} /> : undefined}
              onSide={canSide ? async (q) => { setPanelOpen(false); setSideFor(bot.id); if (!(await side.ask(q))) throw new Error('side') } : undefined}
              onSideOpen={canSide ? toggleSide : undefined} sideOpen={sideOpen}
              onStop={stopBot} />}
          </section>
        ) : groupId ? (
          <section className="chat group-wait">
            {groupStatus === 'error'
              ? <p className="run-error act" role="alert"><span>Không tải được nhóm.</span><button type="button" className="text-act" onClick={retryGroup}>Thử lại</button></p>
              : <p className="group-loading">Đang tải nhóm…</p>}
          </section>
        ) : botId && bots.data ? (
          <section className="chat missing-bot">
            <span className="missing-bot-icon"><Icon name="search" /></span>
            <h2>Không thấy bot này</h2>
            <p>Bot đã bị xoá, hoặc bạn không còn ở space của bot. Hỏi chủ space nếu bạn cần dùng lại.</p>
            {homeBot && <button type="button" className="btn-primary" onClick={() => navigate(`/app/${homeBot.id}${searchWithoutView()}`)}>Về Aris</button>}
          </section>
        ) : <section className="chat" />}
        {group ? showGroupSettings && <GroupSettings group={group} spaceBots={bots.data ?? []}
            onRename={(name) => groupUpdate({ name })} onMain={(mainBotId) => groupUpdate({ mainBotId })}
            onAutoReply={(botId, on) => groupUpdate({ autoReply: { botId, on } })}
            onAdd={(addBotIds) => groupUpdate({ addBotIds }, true)} onRemove={(id) => groupUpdate({ removeBotIds: [id] }, true)}
            onArchive={async () => {
              await rpc.groups.archive({ id: group.id })
              void qc.invalidateQueries({ queryKey: ['groups'] }); void qc.invalidateQueries({ queryKey: ['bots'] })
              navigate(`/app${location.search}`)
            }}
            onOpenBot={(id) => navigate(`/app/${id}${location.search}`)} onClose={() => setGroupSettings(false)} />
          : bot && (sideOpen ? <SideChat key={bot.id} botName={bot.name} side={side} onClose={() => setSideFor(null)} /> : <BotPanel bot={bot} spaceName={space?.name ?? ''} onPatch={(p) => patch.mutateAsync(p).then(() => {})}
            kids={(bots.data ?? []).filter((b) => b.parent?.id === bot.id)} onOpenBot={(id) => navigate(`/app/${id}${searchWithoutView()}`)}
            onOpenApiThread={(id) => { navigate(`/app/${bot.id}?api=${encodeURIComponent(id)}`); if (panelOverlays()) setPanelOpen(false) }}
            onOpenThread={(userId) => { navigate(`/app/${bot.id}?xem=${encodeURIComponent(userId)}`); if (panelOverlays()) setPanelOpen(false) }}
            botView={botView} onBotView={setBotView}
            memoryTick={thread.memoryTick} onClose={() => { if (panelOverlays()) setPanelOpen(false) }}
            initialTab={panelTab} meId={me.data?.user?.id} isAdmin={canAdmin(me.data?.role)}
            historyTick={historyTick} approvalsTick={approvalsTick} modelsTick={modelsTick}
            draft={draft} draftOpen={draftOpen && !phone} onDraftOpen={() => { setDraftOpen(true); if (!phone) openPanel() }}
            isAris={bot.id === onboarding.data?.arisBotId}
            onDelete={(id) => openManage('delete', id)} onArchive={(id) => { void archiveBot(id) }} onDuplicate={openDuplicate} />)}
      </main>
        </>)}
      </div>
      {listScreen && <BottomBar {...rail} />}
      {drawerOpen && <button type="button" className="list-scrim" aria-label="Đóng danh sách" tabIndex={-1} onClick={() => setListDrawer(false)} />}
      {floatOpen && <button type="button" className="panel-scrim" aria-label="Đóng ngăn" tabIndex={-1} onClick={closeRight} />}
      <NotificationDrawer open={noticesOpen} onClose={() => setNoticesOpen(false)} onSettings={openSettings} />
      <TipLayer />
      <CommandPalette data={{ ...pdata, theme, density }} onCommand={onCommand} />
      {creating && spaces.data && (
        <NewBot spaces={spaces.data} defaultSpaceId={bot?.spaceId ?? spaces.data[0]?.id ?? ''} usedMascots={(bots.data ?? []).map((b) => b.mascot)}
          onCreate={(v) => create.mutateAsync(v).then(() => {})} onClose={() => setCreating(false)} />
      )}
      {creatingGroup && spaces.data && (
        <NewGroup spaces={spaces.data} defaultSpaceId={group?.spaceId ?? bot?.spaceId ?? spaces.data[0]?.id ?? ''} bots={bots.data ?? []}
          onClose={() => setCreatingGroup(false)}
          onCreate={async (v) => {
            const g = await rpc.groups.create(v)
            setCreatingGroup(false)
            void qc.invalidateQueries({ queryKey: ['groups'] })
            navigate(`/app/g/${g.id}`)
          }} />
      )}
      {importing && spaces.data && (
        <ImportBot spaces={spaces.data} defaultSpaceId={group?.spaceId ?? bot?.spaceId ?? spaces.data[0]?.id ?? ''}
          onClose={() => setImporting(false)} onNotice={(text) => showToast({ text })}
          onDone={(id) => { setImporting(false); void qc.invalidateQueries({ queryKey: ['bots'] }).then(() => navigate(`/app/${id}${location.search}`)) }} />
      )}
      {importingTeam && spaces.data && (
        <ImportTeam spaces={spaces.data} defaultSpaceId={group?.spaceId ?? bot?.spaceId ?? spaces.data[0]?.id ?? ''}
          onClose={() => setImportingTeam(false)} onNotice={(text) => showToast({ text })}
          onDone={(id, groupId) => { setImportingTeam(false); void qc.invalidateQueries({ queryKey: ['bots'] }).then(() => navigate(groupId ? `/app/g/${groupId}` : id ? `/app/${id}${location.search}` : `/app${location.search}`)) }} />
      )}
      {exportingTeam && spaces.data && (
        <ExportTeam spaces={spaces.data} defaultSpaceId={group?.spaceId ?? bot?.spaceId ?? spaces.data[0]?.id ?? ''}
          onClose={() => setExportingTeam(false)} onNotice={(text) => showToast({ text })} />
      )}
      {creatingSpace && <NewSpace onClose={() => setCreatingSpace(false)} onCreated={() => setCreatingSpace(false)} />}
      {manage?.kind === 'delete' && manageBot && (
        <DeleteBot bot={{ ...manageBot, spaceName: manageSpace?.name ?? '' }} onClose={() => setManage(null)}
          onArchive={() => { void archiveBot(manageBot.id) }}
          onDeleted={() => { const id = manageBot.id; setManage(null); void refreshAfterManage().then(() => leaveIfOpen(id)) }} />
      )}
      {manage?.kind === 'duplicate' && manageBot && (
        <DuplicateBot bot={manageBot} onClose={() => setManage(null)} onNotice={(text) => showToast({ text })}
          onDone={(id) => { setManage(null); void qc.invalidateQueries({ queryKey: ['bots'] }).then(() => navigate(`/app/${id}${location.search}`)) }} />
      )}
      {rosterError && <p className="form-error roster-error" role="alert">{rosterError}</p>}
      {settings && <Settings section={settings} onSection={openSettings} onClose={() => openSettings(null)}
        onSignOut={signOut} />}
    </div>
  )
}
