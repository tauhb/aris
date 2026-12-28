import { type ComponentProps, useEffect, useSyncExternalStore } from 'react'
import type { Icon } from '../components/Icon.tsx'

export type AdminSection = 'overview' | 'module' | 'members' | 'skill' | 'knowledge' | 'connections' | 'plugin-api' | 'member-assets' | 'usage' | 'ratings' | 'budget' | 'pricing' | 'notifications' | 'audit-log'
export type Route = { name: 'shared'; /** NC23a: trang chỉ đọc /chia-se/<key>, ngoài vùng đăng nhập. */ key: string } | { name: 'sign-in' } | { name: 'sign-up' } | { name: 'onboarding' } | { name: 'admin'; section: AdminSection; /** NC6: /admin/kho/<bộ>[/<nguồn>]; NC6b: thêm trang wiki, Thủ thư, review. */ kb?: { collectionId: string; sourceId: string | null; sub: KbSub | null } } | { name: 'app'; botId: string | null; groupId?: string; view?: 'computer' | 'replay'; /** Hộp thư Hội thoại khách (GĐ 6D). */ inbox?: { threadId: string | null }; /** Trang riêng (GĐ 7 P1). */ page?: AppPage }

/** Mười bốn mục của trang quản trị /admin, theo thứ tự trên cột trái: [mã, tên, biểu tượng]. */
export const ADMIN_SECTIONS: Array<[AdminSection, string, ComponentProps<typeof Icon>['name']]> = [
  ['overview', 'Tổng quan', 'activity'], ['module', 'Module', 'apps'], ['members', 'Thành viên và phòng ban', 'users'], ['skill', 'Skill công ty', 'book'], ['knowledge', 'Kho kiến thức', 'library'], ['connections', 'Kết nối công ty', 'apps'], ['plugin-api', 'Plugin và API', 'code'],
  ['member-assets', 'Đồ của nhân sự', 'box'], ['usage', 'Usage theo người', 'table'], ['ratings', 'Đánh giá', 'smile'], ['budget', 'Ngân sách', 'sliders'], ['pricing', 'Bảng giá', 'table'], ['notifications', 'Thông báo', 'bell'], ['audit-log', 'Nhật ký quản trị', 'history'],
]
/** Đường dẫn của một mục quản trị: Tổng quan là /admin, các mục còn lại /admin/<mã>. */
export const adminPath = (s: AdminSection) => (s === 'overview' ? '/admin' : `/admin/${s}`)
/** NC6: mục Kho kiến thức của quản trị, một bộ công ty, hay một nguồn trong bộ (không rời /admin). */
export const adminKbPath = (to?: { collectionId: string; sourceId?: string } | null) => (!to ? '/admin/knowledge' : to.sourceId ? `/admin/knowledge/${to.collectionId}/${to.sourceId}` : `/admin/knowledge/${to.collectionId}`)

/** Mục của trang Skills và Kết nối (GĐ 7 P1), theo thứ tự trên cột. */
export type SkillsSection = 'mine' | 'company' | 'builtin' | 'connections' | 'plugin'
export const SKILLS_SECTIONS: SkillsSection[] = ['mine', 'company', 'builtin', 'connections', 'plugin']
/** Trang riêng trong khung (GĐ 7 P1). id/section null: chưa chọn — máy tính mở mục đầu, điện thoại là màn danh sách. */
export type AppPage =
  /** NC21a: trang Hôm nay. */
  | { kind: 'today' }
  /** GĐ 1: hộp "Chờ bạn". */
  | { kind: 'waiting' }
  | { kind: 'routines'; id: string | null }
  | { kind: 'memory'; scope: 'space' | 'bot' | null; id: string | null }
  | { kind: 'skills'; section: SkillsSection | null }
  /** NC6: Kho kiến thức. collectionId null: chưa chọn bộ (máy tính hiện Thử tìm, điện thoại là màn danh sách). */
  | { kind: 'kb'; collectionId: string | null; sourceId: string | null; sub: KbSub | null }
  /** NC8b: Trang App của space (danh sách) và chi tiết một trang (tab Phiên bản hay Chia sẻ). */
  | { kind: 'apps' }
  | { kind: 'app'; pageId: string; tab: AppTab }
  /** NC18: Bảng dữ liệu (danh sách) và một bảng (dạng xem và dòng đang mở nếu có). */
  | { kind: 'tables' }
  | { kind: 'table'; tableId: string; viewId: string | null; rowId: string | null }
  /** NC19: Workflow (danh sách) và một workflow (canvas hay lịch sử chạy, kèm lần chạy đang mở). */
  | { kind: 'workflows' }
  | { kind: 'workflow'; id: string; tab: 'canvas' | 'runs'; runId: string | null }
/** NC21a: trang Hôm nay. */
export const todayPath = () => '/app/today'
export const waitingPath = () => '/app/waiting'
export const routinePath = (id?: string | null) => (id ? `/app/routines/${id}` : '/app/routines')
export const memoryPath = (to?: { scope: 'space' | 'bot'; id: string } | null) => (to ? `/app/memory/${to.scope}/${to.id}` : '/app/memory')
export const skillsPath = (section?: SkillsSection | null) => (section ? `/app/skills/${section}` : '/app/skills')
/** NC6d: tab mở sẵn của trang chi tiết bộ, qua query `?tab=`. Tab Nguồn và Bot dùng bộ này là mặc định nên không có query. */
export type KbTab = 'gaps' | 'facts'
export const kbTabOf = (search: string): KbTab | null => { const t = new URLSearchParams(search).get('tab'); return t === 'gaps' || t === 'facts' ? t : null }
/** NC6: trang Kho kiến thức, một bộ (kèm tab Lỗ hổng hay Độ phủ nếu cần), hay một nguồn trong bộ. */
export const kbPath = (to?: { collectionId: string; sourceId?: string; tab?: KbTab } | null) => {
  if (!to) return '/app/knowledge'
  if (to.sourceId) return `/app/knowledge/${to.collectionId}/${to.sourceId}`
  return `/app/knowledge/${to.collectionId}${to.tab ? `?tab=${to.tab}` : ''}`
}
/** NC8b: Trang App (danh sách), chi tiết một trang (tab Phiên bản là mặc định). */
export const appsPath = () => '/app/app-pages'
/** Tab của trang App: Phiên bản, Chia sẻ, Quy trình (NC25b: workflow gắn vào trang). */
export type AppTab = 'versions' | 'share' | 'workflows'
const APP_TAB_SEG: Record<Exclude<AppTab, 'versions'>, string> = { share: 'share', workflows: 'workflows' }
export const appPath = (pageId: string, tab: AppTab = 'versions') => (tab === 'versions' ? `/app/app-pages/${pageId}` : `/app/app-pages/${pageId}/${APP_TAB_SEG[tab]}`)
/** NC18: danh sách bảng; một bảng, kèm dạng xem và dòng mở sẵn (query `?row=`). */
export const tablesPath = () => '/app/tables'
export const tablePath = (tableId: string, viewId?: string | null, rowId?: string | null) => `/app/tables/${tableId}${viewId ? `/${viewId}` : ''}${rowId ? `?row=${encodeURIComponent(rowId)}` : ''}`
/** NC19: danh sách workflow; canvas một workflow; lịch sử chạy (kèm lần chạy đang mở). */
export const workflowsPath = () => '/app/workflow'
export const workflowPath = (id: string, tab: 'canvas' | 'runs' = 'canvas', runId?: string | null) => (tab === 'runs' ? `/app/workflow/${id}/runs${runId ? `/${runId}` : ''}` : `/app/workflow/${id}`)
/** Điện thoại: trang đang ở màn danh sách (chưa chọn mục). */
export const pageListScreen = (p: AppPage) => (p.kind === 'skills' ? !p.section : p.kind === 'kb' ? !p.collectionId : p.kind === 'apps' || p.kind === 'today' || p.kind === 'waiting' || p.kind === 'tables' || p.kind === 'workflows' ? true : p.kind === 'app' || p.kind === 'table' || p.kind === 'workflow' ? false : !p.id)
/** ?settings= của bốn mục cũ trong Cài đặt → trang riêng (giữ link cũ trong tin, email, e2e). */
export const MOVED_SETTINGS: Record<string, string> = { skills: '/app/skills/mine', connections: '/app/skills/connections', memory: '/app/memory', routines: '/app/routines' }

/** NC6b: phần con của chi tiết bộ: tab Trang wiki / Thủ thư, một trang (xem, sửa, lịch sử, đề xuất), một review tuần. */
export type KbSub = { tab: 'pages' | 'librarian' } | { page: string; view: 'read' | 'edit' | 'history' | 'proposal' } | { review: string }
const VIEW_OF: Record<string, 'edit' | 'history' | 'proposal'> = { edit: 'edit', history: 'history', proposal: 'proposal' }
const VIEW_SLUG = { read: '', edit: '/edit', history: '/history', proposal: '/proposal' } as const

/** Phần sau /knowledge/ hay /admin/knowledge/: <bộ>[/<nguồn> | /pages[/<trang>[/edit|history|proposal]] | /librarian | /review/<id>]. Dạng lạ: không bộ nào (như trước NC6b). */
export function parseKbRest(rest: string[]): { collectionId: string | null; sourceId: string | null; sub: KbSub | null } {
  const [c, a, b, v] = rest
  const none = { collectionId: null, sourceId: null, sub: null }
  if (!c) return none
  if (rest.length === 1) return { collectionId: c, sourceId: null, sub: null }
  if (a === 'pages' && rest.length === 2) return { collectionId: c, sourceId: null, sub: { tab: 'pages' } }
  if (a === 'librarian' && rest.length === 2) return { collectionId: c, sourceId: null, sub: { tab: 'librarian' } }
  if (a === 'pages' && b && rest.length <= 4) return { collectionId: c, sourceId: null, sub: { page: b, view: v ? VIEW_OF[v] ?? 'read' : 'read' } }
  if (a === 'review' && b && rest.length === 3) return { collectionId: c, sourceId: null, sub: { review: b } }
  if (a && rest.length === 2) return { collectionId: c, sourceId: a, sub: null }
  return none
}
export function kbLibPath(collectionId: string, sub: KbSub, admin = false): string {
  const base = admin ? `/admin/knowledge/${collectionId}` : `/app/knowledge/${collectionId}`
  if ('tab' in sub) return `${base}/${sub.tab === 'pages' ? 'pages' : 'librarian'}`
  if ('review' in sub) return `${base}/review/${sub.review}`
  return `${base}/pages/${sub.page}${VIEW_SLUG[sub.view]}`
}

/**
 * Đường cũ (slug tiếng Việt không dấu) → đường mới. Giữ vĩnh viễn: link cũ còn trong email, tin nhắn, thông báo đã lưu và bookmark.
 */
const LEGACY_PAGES: Record<string, string> = { 'hom-nay': 'today', 'lich-viec': 'routines', 'kho-kien-thuc': 'knowledge', 'trang-app': 'app-pages', bang: 'tables', khach: 'inbox' }
const LEGACY_ADMIN: Record<string, string> = { 'tong-quan': 'overview', 'thanh-vien': 'members', kho: 'knowledge', 'ket-noi': 'connections', 'do-nhan-su': 'member-assets', 'danh-gia': 'ratings', 'ngan-sach': 'budget', 'bang-gia': 'pricing', 'thong-bao': 'notifications', 'nhat-ky': 'audit-log' }
const LEGACY_SKILLS: Record<string, string> = { 'cua-toi': 'mine', 'cong-ty': 'company', 'co-san': 'builtin', 'ket-noi': 'connections' }
const LEGACY_KB_PART: Record<string, string> = { trang: 'pages', 'thu-thu': 'librarian' }
const LEGACY_KB_VIEW: Record<string, string> = { sua: 'edit', 'lich-su': 'history', 'de-xuat': 'proposal' }
const LEGACY_APP_TAB: Record<string, string> = { 'chia-se': 'share', 'quy-trinh': 'workflows' }
const swap = (parts: string[], i: number, map: Record<string, string>) => { const p = parts[i]; if (p && Object.hasOwn(map, p)) parts[i] = map[p]! }
/** `parts` đã tách theo `/`; `from` là vị trí mã bộ kiến thức. */
const swapKb = (parts: string[], from: number) => { swap(parts, from + 1, LEGACY_KB_PART); if (parts[from + 1] === 'pages') swap(parts, from + 3, LEGACY_KB_VIEW) }
export function upgradeLegacyPath(path: string): string {
  const cut = path.search(/[?#]/)
  let tail = cut < 0 ? '' : path.slice(cut)
  const parts = (cut < 0 ? path : path.slice(0, cut)).split('/')
  if (parts[1] === 'chia-se') parts[1] = 'share'
  else if (parts[1] === 'admin') {
    swap(parts, 2, LEGACY_ADMIN)
    if (parts[2] === 'knowledge') swapKb(parts, 3)
  } else if (parts[1] === 'app') {
    swap(parts, 2, LEGACY_PAGES)
    tail = tail.replace(/([?&])tab=danh-gia(?=&|#|$)/, '$1tab=ratings')
    if (parts[2] === 'skills') swap(parts, 3, LEGACY_SKILLS)
    else if (parts[2] === 'knowledge') swapKb(parts, 3)
    else if (parts[2] === 'app-pages') swap(parts, 4, LEGACY_APP_TAB)
    else if (parts[2] === 'workflow') swap(parts, 4, { 'lan-chay': 'runs' })
    else if (parts[2] === 'tables') tail = tail.replace(/([?&])dong=/, '$1row=')
  }
  return parts.join('/') + tail
}

export function parseRoute(input: string): Route {
  const path = upgradeLegacyPath(input)
  const sh = /^\/share\/([^/?#]+)\/?(?:[?#].*)?$/.exec(path)
  if (sh) { try { return { name: 'shared', key: decodeURIComponent(sh[1]!) } } catch { return { name: 'shared', key: sh[1]! } } }
  if (path.startsWith('/onboarding')) return { name: 'onboarding' }
  const a = /^\/admin(?:\/([a-z-]+))?(?:\/([^/?#]+))?(?:\/([^/?#]+))?\/?$/.exec(path) ?? /^\/admin(?:\/([a-z-]+))?/.exec(path)
  if (a) {
    const section = ADMIN_SECTIONS.find(([k]) => k === a[1])?.[0] ?? 'overview'
    if (section === 'knowledge') {
      const k = parseKbRest(path.replace(/^\/admin\/knowledge\/?/, '').split(/[?#]/)[0]!.split('/').filter(Boolean))
      if (k.collectionId) return { name: 'admin', section, kb: { collectionId: k.collectionId, sourceId: k.sourceId, sub: k.sub } }
    }
    return { name: 'admin', section }
  }
  if (path.startsWith('/sign-up')) return { name: 'sign-up' }
  if (path.startsWith('/sign-in') || path === '/') return { name: 'sign-in' }
  // GĐ 7 P1: trang riêng. Phần sau tên trang sai dạng thì về trang không id (máy tính mở mục đầu).
  // NC18: /app/tables[/<bảng>[/<dạng xem>]][?row=<dòng>]. Dạng khác về danh sách.
  const tb = /^\/app\/tables(\/[^?#]*)?(?:\?([^#]*))?(?:#.*)?$/.exec(path)
  if (tb) {
    const rest = (tb[1] ?? '').split('/').filter(Boolean)
    if (rest.length < 1 || rest.length > 2) return { name: 'app', botId: null, page: { kind: 'tables' } }
    return { name: 'app', botId: null, page: { kind: 'table', tableId: rest[0]!, viewId: rest[1] ?? null, rowId: new URLSearchParams(tb[2] ?? '').get('row') || null } }
  }
  // NC19: /app/workflow[/<id>[/runs[/<lần chạy>]]]. Dạng khác về danh sách.
  const wf = /^\/app\/workflow(\/[^?#]*)?(?:[?#].*)?$/.exec(path)
  if (wf) {
    const rest = (wf[1] ?? '').split('/').filter(Boolean)
    const list = { name: 'app', botId: null, page: { kind: 'workflows' } } as const
    if (rest.length === 0) return list
    if (rest.length === 1) return { name: 'app', botId: null, page: { kind: 'workflow', id: rest[0]!, tab: 'canvas', runId: null } }
    if (rest[1] === 'runs' && rest.length <= 3) return { name: 'app', botId: null, page: { kind: 'workflow', id: rest[0]!, tab: 'runs', runId: rest[2] ?? null } }
    return list
  }
  // GĐ 1: /app/waiting[?card=<mã tin>].
  if (/^\/app\/waiting\/?(?:[?#].*)?$/.test(path)) return { name: 'app', botId: null, page: { kind: 'waiting' } }
  const pg = /^\/app\/(today|routines|memory|skills|knowledge|app-pages)(?:\/(.*))?$/.exec(path)
  if (pg) {
    const rest = (pg[2] ?? '').split('/').filter(Boolean)
    if (pg[1] === 'today') return { name: 'app', botId: null, page: { kind: 'today' } }
    if (pg[1] === 'app-pages') {
      // /app/app-pages/<id>[/share|/workflows]; dạng khác về danh sách.
      if (rest.length === 1) return { name: 'app', botId: null, page: { kind: 'app', pageId: rest[0]!, tab: 'versions' } }
      const tab = rest.length === 2 ? (Object.keys(APP_TAB_SEG) as Array<keyof typeof APP_TAB_SEG>).find((k) => APP_TAB_SEG[k] === rest[1]) : undefined
      if (tab) return { name: 'app', botId: null, page: { kind: 'app', pageId: rest[0]!, tab } }
      return { name: 'app', botId: null, page: { kind: 'apps' } }
    }
    if (pg[1] === 'knowledge') return { name: 'app', botId: null, page: { kind: 'kb', ...parseKbRest(rest) } }
    if (pg[1] === 'routines') return { name: 'app', botId: null, page: { kind: 'routines', id: rest.length === 1 ? rest[0]! : null } }
    if (pg[1] === 'memory') {
      const ok = rest.length === 2 && (rest[0] === 'space' || rest[0] === 'bot')
      return { name: 'app', botId: null, page: { kind: 'memory', scope: ok ? (rest[0] as 'space' | 'bot') : null, id: ok ? rest[1]! : null } }
    }
    return { name: 'app', botId: null, page: { kind: 'skills', section: rest.length === 1 ? SKILLS_SECTIONS.find((k) => k === rest[0]) ?? null : null } }
  }
  // Bot không bao giờ có id `inbox`: id là uuid.
  const k = /^\/app\/inbox(?:\/([^/?#]+))?\/?$/.exec(path)
  if (k) return { name: 'app', botId: null, inbox: { threadId: k[1] ?? null } }
  const g = /^\/app\/g\/([^/?#]+)/.exec(path)
  if (g) return { name: 'app', botId: null, groupId: g[1] }
  const m = /^\/app(?:\/([^/?#]+))?(?:\/(computer|replay))?/.exec(path)
  return { name: 'app', botId: m?.[1] ?? null, view: (m?.[2] as 'computer' | 'replay' | undefined) ?? undefined }
}

const listeners = new Set<() => void>()
const notify = () => { for (const l of listeners) l() }
export function navigate(path: string) { history.pushState(null, '', upgradeLegacyPath(path)); notify() }
if (typeof window !== 'undefined') window.addEventListener('popstate', notify)
/** Đang đứng ở đường cũ thì thay bằng đường mới, không thêm mục lịch sử. */
function replaceLegacyLocation() {
  const now = location.pathname + location.search + location.hash
  const next = upgradeLegacyPath(now)
  if (next !== now) replaceRoute(next)
}
export function useRoute(): Route {
  const path = useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb) }, () => location.pathname + (/^\/app\/(tables|bang)\//.test(location.pathname) ? location.search : ''))
  useEffect(replaceLegacyLocation, [])
  return parseRoute(path)
}

/** Query hiện tại (`location.search`), cập nhật khi navigate hay quay lại/tới. */
export function useSearch(): string {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb) }, () => location.search)
}

/** Query `xem`: quản trị đang xem thread của người này với bot đang mở (chỉ đọc). */
export const viewUserOf = (search: string) => new URLSearchParams(search).get('xem') || null
export function useViewUser(): string | null {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb) }, () => viewUserOf(location.search))
}
/** Query `api` (NC11): thread 'api' của chính người xem với bot đang mở (xem và duyệt, không nhắn). */
export const apiViewOf = (search: string) => new URLSearchParams(search).get('api') || null
export function useApiView(): string | null {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb) }, () => apiViewOf(location.search))
}
/** Query `sealed` (GĐ 3 đợt 4): cuộc mật của chính người xem với bot đang mở. */
export const sealedViewOf = (search: string) => new URLSearchParams(search).get('sealed') || null
export function useSealedView(): string | null {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb) }, () => sealedViewOf(location.search))
}
/** Query `work` (GĐ 4): cuộc chat việc nền của chính người xem với bot đang mở. */
export const workViewOf = (search: string) => new URLSearchParams(search).get('work') || null
export function useWorkView(): string | null {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb) }, () => workViewOf(location.search))
}
/** Query bỏ các khoá `keys`, giữ phần còn lại. */
export function searchWithout(search: string, keys: string[]): string {
  const q = new URLSearchParams(search)
  for (const k of keys) q.delete(k)
  const s = q.toString()
  return s ? `?${s}` : ''
}
/** Query hiện tại bỏ `xem`, `api`, `sealed` và `work`, để về thread của mình hay sang bot khác mà không mang theo người đang xem. */
export function searchWithoutView(search = location.search): string {
  const q = new URLSearchParams(search)
  q.delete('xem')
  q.delete('api')
  q.delete('sealed')
  q.delete('work')
  const s = q.toString()
  return s ? `?${s}` : ''
}
/** Query `tab=ratings` (NC20): mở bot với ngăn phải ở tab Đánh giá (chấm Cần xem ở Sidebar). */
export const TAB_RATINGS_QUERY = 'ratings'
export const panelTabOf = (search: string): 'ratings' | null => {
  const tab = new URLSearchParams(search).get('tab')
  // Nhận cả giá trị cũ: effect của Shell chạy trước lúc URL cũ được thay.
  return tab === TAB_RATINGS_QUERY || tab === 'danh-gia' ? 'ratings' : null
}
export const ratingsTabPath = (botId: string) => `/app/${botId}?tab=${TAB_RATINGS_QUERY}`
/** Query hiện tại bỏ `tab`, giữ phần còn lại. */
export function searchWithoutTab(search = location.search): string {
  const q = new URLSearchParams(search)
  q.delete('tab')
  const s = q.toString()
  return s ? `?${s}` : ''
}
/** Đổi đường dẫn mà không thêm mục lịch sử (sửa URL cho khớp trạng thái, không phải chuyển trang). */
export function replaceRoute(path: string) { history.replaceState(null, '', path); notify() }
