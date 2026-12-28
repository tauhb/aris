import {
  Activity, Archive, ArrowDown, ArrowRight, ArrowUp, Bell, Book, Bot, Building2, Calendar, Check, ChevronDown, ChevronLeft, ChevronRight,
  CircleDot, Clock, CodeXml, Copy, Disc, Download, Ellipsis, ExternalLink, Eye, File, FileSpreadsheet, GitBranch, Globe, Hand, History, Inbox,
  Info, KeyRound, Laptop, LayoutGrid, Library, Link, Lock, LogOut, type LucideIcon, Mail, Maximize, Menu, MessageSquareText, Mic, Monitor, Moon,
  PanelRight, PanelTop, Paperclip, Pause, Pencil, Phone, Pin, Play, Plug, Plus, Power, Reply, RotateCcw, Search, Server, Settings, Shield,
  SkipForward, SlidersHorizontal, Smile, Square, Sun, Table, ThumbsDown, ThumbsUp, Trash2, TriangleAlert, Undo2, Upload, Users, Volume2,
  Workflow, X,
} from 'lucide-react'

/** Icon của app: Lucide (ISC, xem public/licenses.txt), nét 1,75. Tên bên trái là tên trong app, nơi dùng không phải biết tên Lucide. */
const ICONS = {
  link: Link, flow: Workflow, bell: Bell, plus: Plus, library: Library, clock: Clock, activity: Activity, phone: Phone, laptop: Laptop, monitor: Monitor,
  gear: Settings, x: X, external: ExternalLink, chevron: ChevronRight, arrow: ArrowRight, clip: Paperclip, speaker: Volume2, mic: Mic, up: ArrowUp,
  'arrow-down': ArrowDown, users: Users, stop: Square, menu: Menu, sun: Sun, moon: Moon, logout: LogOut, check: Check, reply: Reply, smile: Smile,
  copy: Copy, box: Archive, trash: Trash2, pin: Pin, file: File, key: KeyRound, mail: Mail, calendar: Calendar, apps: LayoutGrid, server: Server,
  more: Ellipsis, search: Search, down: ChevronDown, back: ChevronLeft, hand: Hand, point: CircleDot, expand: Maximize, restart: RotateCcw,
  power: Power, warn: TriangleAlert, history: History, play: Play, pause: Pause, teach: Disc, edit: Pencil, download: Download, upload: Upload,
  panel: PanelRight, code: CodeXml, globe: Globe, shield: Shield, side: MessageSquareText, info: Info, 'thumb-up': ThumbsUp, 'thumb-down': ThumbsDown,
  admin: Building2, skip: SkipForward, lock: Lock, bot: Bot, sliders: SlidersHorizontal, eye: Eye, table: Table, space: PanelTop, book: Book,
  git: GitBranch, undo: Undo2, inbox: Inbox, sheet: FileSpreadsheet, plug: Plug,
} satisfies Record<string, LucideIcon>

export type IconName = keyof typeof ICONS
export const ICON_NAMES = Object.keys(ICONS) as IconName[]

export function Icon({ name }: { name: IconName }) {
  const Glyph: LucideIcon | undefined = ICONS[name]
  // Tên tới từ dữ liệu cũ (ép kiểu) thì vẫn giữ chỗ, không làm sập màn.
  return Glyph ? <Glyph className="i" strokeWidth={1.75} aria-hidden="true" /> : <svg className="i" aria-hidden="true" />
}
