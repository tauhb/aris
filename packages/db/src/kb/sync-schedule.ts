// NC6c: lịch đồng bộ chỉ có 4 mốc chọn sẵn; đổi ra Trigger của schedule.ts để dùng chung nextRun.
import type { Trigger } from '../schedule.ts'
import { KbError } from './error.ts'

export type KbSyncKind = 'drive' | 'github' | 'website'
export type KbSyncStatus = 'ok' | 'partial' | 'error' | 'needs_reauth'
export interface KbSyncSchedule { every: 'hour' | '6h' | 'day' | 'week'; at?: string; weekday?: number }
export interface DriveConfig { fileId: string; isFolder: boolean; recursive: boolean; name: string; driveId?: string }
export interface GithubConfig { owner: string; repo: string; branch: string; path: string; exts: string[] }
export interface WebsiteConfig { startUrl: string; mode: 'sitemap' | 'prefix'; sitemapUrl?: string; prefix: string; maxPages: number }
export type KbSyncConfig = DriveConfig | GithubConfig | WebsiteConfig
export interface KbSyncStats { added: number; updated: number; removed: number; unchanged: number; failed: number }
export interface KbSyncRunItem { title: string; change: 'added' | 'updated' | 'removed' | 'failed'; reason?: string }

export const KB_SYNC_LIMITS = {
  perCollection: 10, perOrg: 100, items: 500, runBytes: 200 * 1024 * 1024, fileBytes: 10 * 1024 * 1024,
  runsKept: 30, runItems: 50, leaseMs: 15 * 60_000, manualGapMs: 5 * 60_000, webDefaultPages: 100, webMaxPages: 500,
  failNotifyStreak: 3, driveDepth: 10,
} as const
export const GITHUB_DEFAULT_EXTS = ['md', 'mdx', 'txt', 'pdf', 'docx', 'xlsx', 'pptx', 'csv'] as const

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/
const WD = ['Chủ nhật', 'thứ Hai', 'thứ Ba', 'thứ Tư', 'thứ Năm', 'thứ Sáu', 'thứ Bảy']

export function validateSchedule(input: unknown): KbSyncSchedule {
  const s = (input ?? {}) as Record<string, unknown>
  const at = () => { if (typeof s.at !== 'string' || !HHMM.test(s.at)) throw new KbError('INVALID', 'Chọn giờ theo dạng HH:MM'); return s.at }
  switch (s.every) {
    case 'hour': case '6h': return { every: s.every }
    case 'day': return { every: 'day', at: at() }
    case 'week': {
      const a = at()
      if (typeof s.weekday !== 'number' || !Number.isInteger(s.weekday) || s.weekday < 0 || s.weekday > 6) throw new KbError('INVALID', 'Chọn thứ trong tuần')
      return { every: 'week', at: a, weekday: s.weekday }
    }
    default: throw new KbError('INVALID', 'Lịch đồng bộ không hợp lệ')
  }
}

export function kbSyncTrigger(s: KbSyncSchedule): Trigger {
  if (s.every === 'hour') return { kind: 'schedule', every: 'hour' }
  if (s.every === '6h') return { kind: 'schedule', every: 'cron', cron: '0 */6 * * *' }
  if (s.every === 'day') return { kind: 'schedule', every: 'day', at: s.at! }
  return { kind: 'schedule', every: 'week', at: s.at!, weekday: s.weekday! }
}

export function describeSchedule(s: KbSyncSchedule, _tz: string): string {
  if (s.every === 'hour') return 'Mỗi giờ'
  if (s.every === '6h') return 'Mỗi 6 giờ'
  if (s.every === 'day') return `Mỗi ngày lúc ${s.at}`
  return `Mỗi tuần, ${WD[s.weekday!]} lúc ${s.at}`
}
