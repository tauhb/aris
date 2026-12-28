import { parseMasterKey } from '@aris/db'

/** Trần mặc định số kênh Zalo cá nhân một tiến trình giữ (ARIS_ZALO_MAX_PER_PROCESS không đặt). */
export const ZALO_MAX_PER_PROCESS = 50
/** Trần mặc định số kênh Slack (và riêng Lark) một tiến trình giữ kết nối socket (ARIS_SOCKET_MAX_PER_PROCESS không đặt). */
export const SOCKET_MAX_PER_PROCESS = 200

/** Cấu hình app Meta (GĐ 6E2). Bản Graph theo ARIS_META_GRAPH_URL; kiểm bản đang hỗ trợ khi kiểm thật. */
export interface MetaConf { appId: string; appSecret: string; verifyToken: string; graphUrl: string; dialogUrl: string }
/** Cấu hình app Zalo (GĐ 6E2): Secret key dùng cho đổi mã và kiểm chữ ký webhook. */
export interface ZaloOaConf { appId: string; appSecret: string; oauthUrl: string; apiUrl: string }

export interface ChannelsEnv {
  databaseUrl: string; masterKey: Buffer; internalSecret: string; runtimeUrl: string
  /** Route nội bộ của API (chế độ Thành viên): ARIS_API_INTERNAL_URL, mặc định http://127.0.0.1:3136 (stack đặt cổng API + 36). */
  apiInternalUrl: string
  /** Gốc công khai Telegram gọi tới (https thật, hoặc đường hầm cloudflared khi dev). */
  publicUrl: string
  telegramApiUrl: string
  /** Gốc Zalo Bot API (ARIS_ZALO_BOT_API_URL, mặc định https://bot-api.zapps.me). */
  zaloBotApiUrl: string
  /** Gốc Slack Web API (ARIS_SLACK_API_URL, mặc định https://slack.com/api). */
  slackApiUrl: string; port: number
  /** Cổng route nội bộ, chỉ nghe 127.0.0.1 (API gọi qua ARIS_CHANNELS_INTERNAL_URL). */
  internalPort: number; baseUrl: string
  smtpUrl?: string; mailFrom: string; mailOutbox?: string
  /** Cho phép nối IMAP/SMTP tới địa chỉ riêng/vòng lặp (ARIS_MAIL_ALLOW_PRIVATE=1; chỉ dev/test). Mặc định tắt. */
  mailAllowPrivate: boolean
  /** Trần số kênh Zalo cá nhân một tiến trình giữ (ARIS_ZALO_MAX_PER_PROCESS, mặc định ZALO_MAX_PER_PROCESS). */
  zaloMaxPerProcess: number
  /** Trần số kênh mỗi loại Slack/Lark một tiến trình giữ (ARIS_SOCKET_MAX_PER_PROCESS, mặc định SOCKET_MAX_PER_PROCESS). */
  socketMaxPerProcess: number
  /** CHỈ CHO E2E: cổng điều khiển Zalo giả; có biến này thì không gọi Zalo thật. */
  zaloFakePort?: number
  /** CHỈ CHO E2E: cổng điều khiển Slack giả; có biến này thì không gọi Slack thật. */
  slackFakePort?: number
  /** CHỈ CHO E2E: cổng điều khiển Lark giả; có biến này thì không gọi Lark thật. */
  larkFakePort?: number
  /** NC4: địa chỉ whisper.cpp server nội bộ (ARIS_WHISPER_URL); null: tắt nghe tin thoại. */
  whisperUrl: string | null
  /** GĐ 6E2: app Meta (Messenger, Instagram); undefined: chưa cấu hình. */
  meta?: MetaConf
  /** GĐ 6E2: app Zalo OA; undefined: chưa cấu hình. */
  zaloOa?: ZaloOaConf
}
const need = (src: Record<string, string | undefined>, k: string) => { const v = src[k]; if (!v) throw new Error(`thiếu ${k}`); return v }
export function loadChannelsEnv(src: Record<string, string | undefined> = process.env): ChannelsEnv {
  const internalSecret = need(src, 'ARIS_INTERNAL_SECRET')
  // Stack sinh 32 ký tự hex (16 byte); ngắn hơn thì đoán được.
  if (internalSecret.length < 32) throw new Error('ARIS_INTERNAL_SECRET cần ít nhất 32 ký tự')
  const port = Number(src.PORT ?? 3340)
  const zaloMax = Number(src.ARIS_ZALO_MAX_PER_PROCESS || ZALO_MAX_PER_PROCESS)
  // Zalo giả chỉ cho e2e: cần cả ARIS_E2E=1, cổng là số nguyên hợp lệ.
  let zaloFakePort: number | undefined
  if (src.ARIS_ZALO_FAKE_PORT) {
    if (src.ARIS_E2E !== '1') throw new Error('ARIS_ZALO_FAKE_PORT chỉ dùng cùng ARIS_E2E=1')
    zaloFakePort = Number(src.ARIS_ZALO_FAKE_PORT)
    if (!Number.isInteger(zaloFakePort) || zaloFakePort < 1 || zaloFakePort > 65535) throw new Error('ARIS_ZALO_FAKE_PORT cần là cổng hợp lệ')
  }
  // Slack giả chỉ cho e2e: như Zalo giả.
  let slackFakePort: number | undefined
  if (src.ARIS_SLACK_FAKE_PORT) {
    if (src.ARIS_E2E !== '1') throw new Error('ARIS_SLACK_FAKE_PORT chỉ dùng cùng ARIS_E2E=1')
    slackFakePort = Number(src.ARIS_SLACK_FAKE_PORT)
    if (!Number.isInteger(slackFakePort) || slackFakePort < 1 || slackFakePort > 65535) throw new Error('ARIS_SLACK_FAKE_PORT cần là cổng hợp lệ')
  }
  // Lark giả chỉ cho e2e: như Zalo giả.
  let larkFakePort: number | undefined
  if (src.ARIS_LARK_FAKE_PORT) {
    if (src.ARIS_E2E !== '1') throw new Error('ARIS_LARK_FAKE_PORT chỉ dùng cùng ARIS_E2E=1')
    larkFakePort = Number(src.ARIS_LARK_FAKE_PORT)
    if (!Number.isInteger(larkFakePort) || larkFakePort < 1 || larkFakePort > 65535) throw new Error('ARIS_LARK_FAKE_PORT cần là cổng hợp lệ')
  }
  if (!Number.isInteger(zaloMax) || zaloMax < 1) throw new Error('ARIS_ZALO_MAX_PER_PROCESS cần là số nguyên dương')
  const socketMax = Number(src.ARIS_SOCKET_MAX_PER_PROCESS || SOCKET_MAX_PER_PROCESS)
  if (!Number.isInteger(socketMax) || socketMax < 1) throw new Error('ARIS_SOCKET_MAX_PER_PROCESS cần là số nguyên dương')
  /** Đủ bộ biến thì bật; thiếu một biến thì coi như chưa cấu hình và cảnh báo tên biến thiếu (không in giá trị). */
  const set = (names: string[]) => {
    const miss = names.filter((n) => !src[n])
    if (miss.length && miss.length < names.length) console.warn(`[channels] thiếu ${miss.join(', ')}: mục tương ứng ở "Nối kênh" hiện "Chưa cấu hình"`)
    return miss.length === 0
  }
  const url = (k: string, def: string) => (src[k] || def).replace(/\/+$/, '')
  const meta: MetaConf | undefined = set(['ARIS_META_APP_ID', 'ARIS_META_APP_SECRET', 'ARIS_META_VERIFY_TOKEN'])
    ? { appId: src.ARIS_META_APP_ID!, appSecret: src.ARIS_META_APP_SECRET!, verifyToken: src.ARIS_META_VERIFY_TOKEN!,
        graphUrl: url('ARIS_META_GRAPH_URL', 'https://graph.facebook.com/v21.0'), dialogUrl: url('ARIS_META_DIALOG_URL', 'https://www.facebook.com/v21.0/dialog/oauth') }
    : undefined
  const zaloOa: ZaloOaConf | undefined = set(['ARIS_ZALO_APP_ID', 'ARIS_ZALO_APP_SECRET'])
    ? { appId: src.ARIS_ZALO_APP_ID!, appSecret: src.ARIS_ZALO_APP_SECRET!, oauthUrl: url('ARIS_ZALO_OAUTH_URL', 'https://oauth.zaloapp.com/v4'), apiUrl: url('ARIS_ZALO_OA_API_URL', 'https://openapi.zalo.me') }
    : undefined
  return {
    databaseUrl: need(src, 'DATABASE_URL'), masterKey: parseMasterKey(need(src, 'ARIS_MASTER_KEY')), internalSecret,
    runtimeUrl: src.ARIS_RUNTIME_INTERNAL_URL ?? 'http://127.0.0.1:3200',
    apiInternalUrl: (src.ARIS_API_INTERNAL_URL || 'http://127.0.0.1:3136').replace(/\/+$/, ''),
    publicUrl: need(src, 'ARIS_CHANNELS_PUBLIC_URL').replace(/\/+$/, ''),
    telegramApiUrl: (src.ARIS_TELEGRAM_API_URL || 'https://api.telegram.org').replace(/\/+$/, ''),
    zaloBotApiUrl: (src.ARIS_ZALO_BOT_API_URL || 'https://bot-api.zapps.me').replace(/\/+$/, ''),
    slackApiUrl: (src.ARIS_SLACK_API_URL || 'https://slack.com/api').replace(/\/+$/, ''),
    port, internalPort: Number(src.ARIS_CHANNELS_INTERNAL_PORT ?? port + 1), baseUrl: src.ARIS_BASE_URL ?? 'http://localhost:5190',
    smtpUrl: src.ARIS_SMTP_URL || undefined, mailFrom: src.ARIS_MAIL_FROM ?? 'aris <no-reply@localhost>', mailOutbox: src.ARIS_MAIL_OUTBOX || undefined,
    mailAllowPrivate: src.ARIS_MAIL_ALLOW_PRIVATE === '1' && src.NODE_ENV !== 'production',
    zaloMaxPerProcess: zaloMax,
    socketMaxPerProcess: socketMax,
    zaloFakePort, slackFakePort, larkFakePort,
    whisperUrl: src.ARIS_WHISPER_URL ? src.ARIS_WHISPER_URL.replace(/\/+$/, '') : null,
    meta, zaloOa,
  }
}
