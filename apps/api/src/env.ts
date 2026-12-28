import { modelEgressFromEnv, type ModelEgressPolicy } from '@aris/contracts/model-egress'
import { selfFromEnv, type SourceNet } from '@aris/contracts/source-egress'
import { GOOGLE_OAUTH, parseMasterKey } from '@aris/db'
import type { ConnectorEgress } from './connector-egress.ts'

export interface Env {
  databaseUrl: string; appDatabaseUrl: string; masterKey: Buffer; authSecret: string; baseUrl: string; reauthMs: number
  smtpUrl?: string; mailFrom: string; mailOutbox?: string
  /** ARIS_SIGNUP (N1): `invite` chỉ tạo tài khoản bằng liên kết nhận quyền chủ hoặc liên kết mời; `open` (mặc định) ai cũng tạo được. */
  signupMode: SignupMode
  /** N1: máy có dịch vụ sao lưu (ARIS_BACKUP=1) và có đích ngoài máy hay không (ARIS_BACKUP_OFFSITE=1). */
  backup: boolean; backupOffsite: boolean
  /** Web push (ARIS_VAPID_PUBLIC_KEY, ARIS_VAPID_PRIVATE_KEY, ARIS_VAPID_SUBJECT). null: chưa cấu hình, kênh đẩy tự ẩn. */
  vapid: { publicKey: string; privateKey: string; subject: string } | null
  /** Địa chỉ nội bộ người vận hành mở cho model (ARIS_MODEL_INTERNAL_HOSTS); mặc định không có. */
  modelEgress: ModelEgressPolicy
  /** Gói ChatGPT mặc định tắt vì điều khoản của OpenAI (docs/spike-b-goi-thue-bao-tren-server.md); ARIS_CHATGPT_SIGNIN=1 mới bật. Tắt: ẩn nút, không đăng nhập được, gateway không gọi, dữ liệu giữ nguyên. */
  chatgptSignin: boolean
  chatgptAuthUrl: string
  chatgptBaseUrl: string
  /** Gói SuperGrok mặc định tắt vì chưa rõ điều khoản của xAI; ARIS_SUPERGROK_SIGNIN=1 mới bật. */
  supergrokSignin: boolean
  xaiAuthUrl: string
  xaiBaseUrl: string
  /** Gói Copilot chưa chạy thật nên mặc định tắt; ARIS_COPILOT_SIGNIN=1 mới bật. */
  copilotSignin: boolean
  githubUrl: string
  githubApiUrl: string
  /** Gốc tải tarball plugin (ARIS_GITHUB_CODELOAD_URL). */
  githubCodeloadUrl: string
  /** GITHUB_TOKEN: chỉ nâng giới hạn gọi GitHub; không bao giờ log. */
  githubToken: string | undefined
  copilotBaseUrl: string
  /** Điểm cuối OAuth của Google (ARIS_GOOGLE_*_URL); mặc định là của Google, test trỏ máy chủ giả. */
  google: { authorizeUrl: string; tokenUrl: string; userinfoUrl: string; revokeUrl: string }
  /** Gốc API Composio (ARIS_COMPOSIO_URL); test trỏ Composio giả. */
  composioUrl: string
  /** Gốc API Brave, Tavily (đổi được để test dùng máy chủ giả). */
  braveUrl: string
  tavilyUrl: string
  /** host:port coi là DeepSeek chính chủ cho tìm kiếm; chỉ test gán, không đọc từ biến môi trường. */
  deepseekHosts: string[]
  /** Luật mạng khi gọi máy chủ MCP dán tay và máy chủ uỷ quyền của nó; mặc định rỗng (https công khai, cổng 443). Chỉ test đặt. */
  connectorEgress: ConnectorEgress
  /** Số lần thử máy chủ MCP (thử, thêm) mỗi người mỗi phút (ARIS_MCP_PROBE_PER_MINUTE, mặc định 10). */
  mcpProbePerMinute: number
  /** Địa chỉ của aris luôn chặn khi gọi nguồn API và GitHub (ARIS_SELF_CIDRS, ARIS_SELF_HOSTS). */
  sourceSelf: SourceNet['self']
  /** Chỉ test đặt: DNS giả, CA tự ký, luật luôn chặn thay thế. */
  sourceTesting: Partial<Pick<SourceNet, 'lookup' | 'ca' | 'alwaysBlocked'>>
  /** Số lần tải tệp mô tả nguồn API (xem trước, lưu) mỗi người mỗi phút (ARIS_SOURCE_PREVIEW_PER_MINUTE, mặc định 10). */
  sourcePreviewPerMinute: number
  /** Cổng listener nội bộ cho apps/channels (ARIS_API_INTERNAL_PORT, mặc định PORT + 36); luôn chỉ nghe 127.0.0.1. */
  apiInternalPort: number
  /** NC4: địa chỉ whisper.cpp (ARIS_WHISPER_URL, cùng biến với apps/channels); có thì kênh nghe được tin thoại. */
  whisperUrl: string | undefined
  /** ARIS_CHANNELS_PUBLIC_URL: gốc công khai của dịch vụ kênh, để hiện mã nhúng widget ở Cài đặt. */
  channelsPublicUrl: string | undefined
  /** NC8b: ARIS_APP_ORIGIN, origin riêng phục vụ trang App (/a/*; /a-lib/* phục vụ ở cả origin này và origin chính cho xem nội bộ); không đặt thì dùng ARIS_BASE_URL. */
  appOrigin?: string
  /** GĐ 6E2: gốc trang đăng nhập Meta/Zalo được phép chuyển hướng tới (mặc định của nền tảng; e2e thêm máy giả qua ARIS_META_DIALOG_URL, ARIS_ZALO_OAUTH_URL). */
  oauthOrigins: OAuthOrigins
  /** NC15b: trần tháng (USD) đặt sẵn cho công ty mới (ARIS_DEFAULT_ORG_BUDGET_USD). Đổi theo anh 25/11/2026: mặc định không đặt trần; nhà vận hành đặt số dương để bật. */
  defaultOrgBudgetUsd: number | null
  /** NC6b: ARIS_KB_RUN_NOW_GAP_MS, giãn cách tối thiểu giữa hai lần "Chưng cất ngay" (chỉ stack dev/e2e đặt); không đặt thì dùng mặc định 10 phút của Thủ thư. */
  kbRunNowGapMs: number | null
}

export type SignupMode = 'open' | 'invite'
export type OAuthOrigins = { meta: string[]; zalo: string[] }
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
/** Gốc được phép: https, hoặc http chỉ với loopback (máy giả của test/e2e). URL hỏng thì bỏ qua. */
function originOf(raw: string | undefined): string | null {
  if (!raw) return null
  try { const u = new URL(raw); return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname)) ? u.origin : null } catch { return null }
}
export function oauthOriginsFromEnv(src: Record<string, string | undefined>): OAuthOrigins {
  const add = (base: string[], raw: string | undefined) => { const o = originOf(raw); return o && !base.includes(o) ? [...base, o] : base }
  return {
    meta: add(['https://www.facebook.com', 'https://facebook.com'], src.ARIS_META_DIALOG_URL),
    zalo: add(['https://oauth.zaloapp.com'], src.ARIS_ZALO_OAUTH_URL),
  }
}

export function loadEnv(src: Record<string, string | undefined> = process.env): Env {
  const need = (k: string) => { const v = src[k]; if (!v) throw new Error(`thiếu biến môi trường ${k}`); return v }
  return {
    databaseUrl: need('DATABASE_URL'),
    appDatabaseUrl: need('APP_DATABASE_URL'),
    masterKey: parseMasterKey(need('ARIS_MASTER_KEY')),
    authSecret: need('BETTER_AUTH_SECRET'),
    baseUrl: src.ARIS_BASE_URL ?? 'http://localhost:3100',
    reauthMs: Number(src.ARIS_REAUTH_MS ?? 30_000),
    signupMode: signupMode(src.ARIS_SIGNUP),
    backup: src.ARIS_BACKUP === '1',
    backupOffsite: src.ARIS_BACKUP_OFFSITE === '1',
    smtpUrl: src.ARIS_SMTP_URL || undefined,
    mailFrom: src.ARIS_MAIL_FROM ?? 'aris <no-reply@localhost>',
    mailOutbox: src.ARIS_MAIL_OUTBOX || undefined,
    modelEgress: modelEgressFromEnv(src),
    vapid: vapidFromEnv(src),
    chatgptSignin: src.ARIS_CHATGPT_SIGNIN === '1',
    chatgptAuthUrl: src.ARIS_CHATGPT_AUTH_URL ?? 'https://auth.openai.com',
    chatgptBaseUrl: src.ARIS_CHATGPT_BASE_URL ?? 'https://chatgpt.com/backend-api/codex',
    supergrokSignin: src.ARIS_SUPERGROK_SIGNIN === '1',
    xaiAuthUrl: src.ARIS_XAI_AUTH_URL ?? 'https://auth.x.ai',
    xaiBaseUrl: src.ARIS_XAI_BASE_URL ?? 'https://api.x.ai/v1',
    copilotSignin: src.ARIS_COPILOT_SIGNIN === '1',
    githubUrl: src.ARIS_GITHUB_URL ?? 'https://github.com',
    githubApiUrl: src.ARIS_GITHUB_API_URL ?? 'https://api.github.com',
    githubCodeloadUrl: (src.ARIS_GITHUB_CODELOAD_URL ?? 'https://codeload.github.com').replace(/\/+$/, ''),
    githubToken: src.GITHUB_TOKEN || undefined,
    copilotBaseUrl: src.ARIS_COPILOT_BASE_URL ?? 'https://api.githubcopilot.com',
    google: {
      authorizeUrl: src.ARIS_GOOGLE_AUTHORIZE_URL ?? GOOGLE_OAUTH.authorizeUrl,
      tokenUrl: src.ARIS_GOOGLE_TOKEN_URL ?? GOOGLE_OAUTH.tokenUrl,
      userinfoUrl: src.ARIS_GOOGLE_USERINFO_URL ?? GOOGLE_OAUTH.userinfoUrl,
      revokeUrl: src.ARIS_GOOGLE_REVOKE_URL ?? GOOGLE_OAUTH.revokeUrl,
    },
    composioUrl: (src.ARIS_COMPOSIO_URL ?? 'https://backend.composio.dev').replace(/\/+$/, ''),
    // Runtime đọc cùng hai biến này (như ARIS_COMPOSIO_URL) nên khoá kiểm ở API và khoá dùng ở runtime đi cùng một địa chỉ.
    braveUrl: (src.ARIS_BRAVE_URL ?? 'https://api.search.brave.com').replace(/\/+$/, ''),
    tavilyUrl: (src.ARIS_TAVILY_URL ?? 'https://api.tavily.com').replace(/\/+$/, ''),
    deepseekHosts: [],
    connectorEgress: {},
    mcpProbePerMinute: probePerMinute(src.ARIS_MCP_PROBE_PER_MINUTE),
    sourceSelf: selfFromEnv(src),
    sourceTesting: {},
    sourcePreviewPerMinute: probePerMinute(src.ARIS_SOURCE_PREVIEW_PER_MINUTE),
    apiInternalPort: Number(src.ARIS_API_INTERNAL_PORT || Number(src.PORT ?? 3100) + 36),
    whisperUrl: src.ARIS_WHISPER_URL?.trim() || undefined,
    channelsPublicUrl: src.ARIS_CHANNELS_PUBLIC_URL?.trim().replace(/\/+$/, '') || undefined,
    appOrigin: src.ARIS_APP_ORIGIN?.trim().replace(/\/+$/, '') || undefined,
    oauthOrigins: oauthOriginsFromEnv(src),
    defaultOrgBudgetUsd: defaultOrgBudget(src.ARIS_DEFAULT_ORG_BUDGET_USD),
    kbRunNowGapMs: Number(src.ARIS_KB_RUN_NOW_GAP_MS) > 0 ? Number(src.ARIS_KB_RUN_NOW_GAP_MS) : null,
  }
}

/** Đủ cặp khoá và subject (mailto: hoặc https; thiếu thì dùng ARIS_BASE_URL nếu là https) mới bật: máy chủ push từ chối subject lạ. */
export function vapidFromEnv(src: Record<string, string | undefined>): Env['vapid'] {
  const publicKey = src.ARIS_VAPID_PUBLIC_KEY?.trim(), privateKey = src.ARIS_VAPID_PRIVATE_KEY?.trim()
  if (!publicKey || !privateKey) return null
  const subject = src.ARIS_VAPID_SUBJECT?.trim() || (src.ARIS_BASE_URL?.startsWith('https://') ? src.ARIS_BASE_URL : '')
  if (!/^(mailto:|https:\/\/)/.test(subject)) { console.warn('[notify] thiếu ARIS_VAPID_SUBJECT (mailto: hoặc https): kênh đẩy đang tắt'); return null }
  return { publicKey, privateKey, subject }
}

/** ARIS_DEFAULT_ORG_BUDGET_USD: thiếu hay chuỗi rỗng là không đặt trần; không phải số dương thì báo lỗi khi khởi động. */
export function defaultOrgBudget(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) throw new Error('ARIS_DEFAULT_ORG_BUDGET_USD phải là số dương (hoặc để trống để không đặt trần).')
  return n
}

/** ARIS_MCP_PROBE_PER_MINUTE: số nguyên dương; thiếu, sai dạng (NaN tắt giới hạn), hay ≤ 0 thì 10. */
export function probePerMinute(raw: string | undefined): number {
  const n = Number(raw)
  return raw !== undefined && raw.trim() !== '' && Number.isFinite(n) && n > 0 ? Math.floor(n) || 10 : 10
}

/** Route nội bộ của apps/channels: listener riêng ở cổng PORT+1 của channels (mặc định 3340 + 1), chỉ nghe 127.0.0.1. */
export function channelsInternalUrl(src: Record<string, string | undefined> = process.env): string {
  return (src.ARIS_CHANNELS_INTERNAL_URL || 'http://127.0.0.1:3341').replace(/\/+$/, '')
}

function signupMode(raw: string | undefined): SignupMode {
  if (!raw) return 'open'
  if (raw !== 'open' && raw !== 'invite') throw new Error('ARIS_SIGNUP chỉ nhận open hoặc invite')
  return raw
}
