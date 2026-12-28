import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runMigrations } from '@aris/db'
import { createTestDatabase } from '@aris/testkit'

const ROOT = resolve(import.meta.dirname, '../../..')

export interface Stack { /** URL chủ CSDL (bỏ qua RLS) để e2e chèn dữ liệu mồi. */ ownerUrl: string; webUrl: string; apiUrl: string; channelsUrl: string; outboxFile: string; stop(): Promise<void>; logs(): string }

function secrets(envFile?: string): Record<string, string> {
  if (envFile && existsSync(envFile)) return Object.fromEntries(readFileSync(envFile, 'utf8').split('\n').filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)))
  const v = { ARIS_MASTER_KEY: randomBytes(32).toString('base64'), BETTER_AUTH_SECRET: randomBytes(32).toString('hex'), ARIS_INTERNAL_SECRET: randomBytes(16).toString('hex') }
  if (envFile) writeFileSync(envFile, `${Object.entries(v).map(([k, x]) => `${k}=${x}`).join('\n')}\n`, { mode: 0o600 })
  return v
}

async function waitHttp(url: string, ms = 90_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(url); if (r.status < 500) return } catch {}
    await new Promise((r) => setTimeout(r, 400))
  }
  throw new Error(`không lên: ${url}`)
}

export async function startStack(o: { dbUrlOwner?: string; dbUrlApp?: string; webPort?: number; apiPort?: number; runtimePort?: number; channelsPort?: number; telegramApiUrl?: string; zaloFakePort?: number; zaloBotApiUrl?: string; slackFakePort?: number; larkFakePort?: number; kbSyncWebHosts?: string; envFile?: string
  meta?: { appId: string; appSecret: string; verifyToken: string; graphUrl: string; dialogUrl: string }
  zaloOa?: { appId: string; appSecret: string; oauthUrl: string; apiUrl: string } } = {}): Promise<Stack> {
  let owner = o.dbUrlOwner, app = o.dbUrlApp
  const cleanups: Array<() => Promise<void>> = []
  if (!owner || !app) { const t = await createTestDatabase(); owner = t.ownerUrl; app = t.appUrl; cleanups.push(() => t.drop()) }
  await runMigrations(owner)
  const apiPort = o.apiPort ?? 3310, runtimePort = o.runtimePort ?? 3320, webPort = o.webPort ?? 5190
  // Cổng kênh khách: api + 30 (dev 3340, không trùng hub 3330; e2e 3441).
  // Cổng nội bộ api + 35 (không phải channels + 1): stack test chạy api 3311 thì channels 3341 không trùng cổng nội bộ của dev (3345).
  const channelsPort = o.channelsPort ?? apiPort + 30, channelsInternalPort = apiPort + 35
  // Cổng nội bộ của API cho apps/channels (chế độ Thành viên): api + 36, chỉ 127.0.0.1.
  const apiInternalPort = apiPort + 36
  const dataDir = resolve(ROOT, '.data', String(apiPort)); mkdirSync(dataDir, { recursive: true })
  // Thư dev của lần chạy trước không còn giá trị (mã hết hạn); bắt đầu file mới để không đọc nhầm mã cũ.
  writeFileSync(resolve(dataDir, 'outbox.jsonl'), '', { mode: 0o600 })
  const env = {
    ...process.env, ...secrets(o.envFile),
    DATABASE_URL: owner, APP_DATABASE_URL: app, ARIS_BASE_URL: `http://localhost:${webPort}`,
    ARIS_GATEWAY_URL: `http://127.0.0.1:${apiPort}/llm/v1`, ARIS_RUNTIME_INTERNAL_URL: `http://127.0.0.1:${runtimePort}`,
    ARIS_DATA_DIR: dataDir, ARIS_API_URL: `http://127.0.0.1:${apiPort}`, ARIS_MAIL_OUTBOX: resolve(dataDir, 'outbox.jsonl'),
    // Stack dev chạy model giả và Ollama trên máy; production mặc định không mở địa chỉ nội bộ nào.
    ARIS_MODEL_INTERNAL_HOSTS: process.env.ARIS_MODEL_INTERNAL_HOSTS ?? '',
    ARIS_DEV_MODEL_ANY_PORT_HOSTS: '127.0.0.1,localhost',
    // Hub cho aris-hand trong máy tính của bot; container gọi về cổng này.
    ARIS_HAND_LISTEN: `127.0.0.1:${runtimePort + 10}`,
    // Route nội bộ của channels nghe cổng riêng (api + 35), chỉ 127.0.0.1.
    ARIS_CHANNELS_INTERNAL_URL: `http://127.0.0.1:${channelsInternalPort}`,
    ARIS_API_INTERNAL_PORT: String(apiInternalPort), ARIS_API_INTERNAL_URL: `http://127.0.0.1:${apiInternalPort}`,
    // Telegram cần https công khai: dev đặt ARIS_CHANNELS_PUBLIC_URL là địa chỉ đường hầm (cloudflared) trỏ vào cổng này; không đặt thì dùng địa chỉ máy (chỉ Telegram giả gọi được).
    ARIS_CHANNELS_PUBLIC_URL: process.env.ARIS_CHANNELS_PUBLIC_URL ?? `http://127.0.0.1:${channelsPort}`,
    // NC6b: e2e cần Thủ thư chạy nhanh sau "Chưng cất ngay" (giãn cách mặc định giữa hai lần là 10 phút; tick nền mặc định 5 phút). Chỉ đặt khi chưa có từ ngoài.
    ARIS_KB_RUN_NOW_GAP_MS: process.env.ARIS_KB_RUN_NOW_GAP_MS ?? '1000',
    ARIS_KB_LIBRARIAN_TICK_MS: process.env.ARIS_KB_LIBRARIAN_TICK_MS ?? '3000',
  }
  let out = ''
  const kids: ChildProcess[] = []
  const run = (name: string, cwd: string, args: string[], extra: Record<string, string>) => {
    const c = spawn('pnpm', args, { cwd: resolve(ROOT, cwd), env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    c.stdout!.on('data', (d) => { out = (`${out}[${name}] ${d}`).slice(-50_000) })
    c.stderr!.on('data', (d) => { out = (`${out}[${name}] ${d}`).slice(-50_000) })
    kids.push(c)
  }
  run('api', 'apps/api', ['exec', 'tsx', 'src/index.ts'], {
    PORT: String(apiPort),
    // GĐ 6E2: api chỉ chuyển hướng tới trang đăng nhập có gốc được phép (oauthOrigins); e2e thêm gốc của máy giả, cùng biến với channels.
    ...(o.meta ? { ARIS_META_DIALOG_URL: o.meta.dialogUrl } : {}),
    ...(o.zaloOa ? { ARIS_ZALO_OAUTH_URL: o.zaloOa.oauthUrl } : {}),
  })
  run('runtime', 'apps/runtime', ['exec', 'tsx', 'src/main.ts'], { PORT: String(runtimePort),
    // NC6c: website giả của e2e đóng vai trang công khai cho đồng bộ Kho (runtime chỉ nhận khi có ARIS_E2E=1).
    ...(o.kbSyncWebHosts ? { ARIS_KB_SYNC_WEB_HOSTS: o.kbSyncWebHosts, ARIS_E2E: '1' } : {}) })
  run('channels', 'apps/channels', ['exec', 'tsx', 'src/main.ts'], {
    PORT: String(channelsPort), ARIS_CHANNELS_INTERNAL_PORT: String(channelsInternalPort),
    ...(o.telegramApiUrl ? { ARIS_TELEGRAM_API_URL: o.telegramApiUrl } : {}),
    // Zalo giả chạy trong tiến trình channels; main.ts chỉ nhận khi có cả ARIS_E2E=1.
    ...(o.zaloFakePort ? { ARIS_ZALO_FAKE_PORT: String(o.zaloFakePort), ARIS_E2E: '1' } : {}),
    // Zalo Bot API giả (máy chủ riêng của test); Slack và Lark giả chạy trong tiến trình channels, cũng chỉ nhận khi có ARIS_E2E=1.
    ...(o.zaloBotApiUrl ? { ARIS_ZALO_BOT_API_URL: o.zaloBotApiUrl } : {}),
    ...(o.slackFakePort ? { ARIS_SLACK_FAKE_PORT: String(o.slackFakePort), ARIS_E2E: '1' } : {}),
    ...(o.larkFakePort ? { ARIS_LARK_FAKE_PORT: String(o.larkFakePort), ARIS_E2E: '1' } : {}),
    // GĐ 6E2: app Meta/Zalo giả (chỉ e2e). ARIS_E2E=1 cho phép tải ảnh khách từ 127.0.0.1 (máy giả).
    ...(o.meta ? { ARIS_META_APP_ID: o.meta.appId, ARIS_META_APP_SECRET: o.meta.appSecret, ARIS_META_VERIFY_TOKEN: o.meta.verifyToken, ARIS_META_GRAPH_URL: o.meta.graphUrl, ARIS_META_DIALOG_URL: o.meta.dialogUrl, ARIS_E2E: '1' } : {}),
    ...(o.zaloOa ? { ARIS_ZALO_APP_ID: o.zaloOa.appId, ARIS_ZALO_APP_SECRET: o.zaloOa.appSecret, ARIS_ZALO_OAUTH_URL: o.zaloOa.oauthUrl, ARIS_ZALO_OA_API_URL: o.zaloOa.apiUrl, ARIS_E2E: '1' } : {}),
  })
  run('web', 'apps/web', ['exec', 'vite', '--port', String(webPort), '--strictPort'], {})
  const stop = async () => {
    // pnpm không chuyển tín hiệu cho tiến trình cháu, nên dừng cả nhóm tiến trình.
    const signal = (k: ChildProcess, s: NodeJS.Signals) => { try { process.kill(-k.pid!, s) } catch {} }
    for (const k of kids) signal(k, 'SIGTERM')
    await new Promise((r) => setTimeout(r, 1500))
    for (const k of kids) signal(k, 'SIGKILL')
    for (const c of cleanups) await c()
  }
  try {
    await waitHttp(`http://127.0.0.1:${apiPort}/health`)
    await waitHttp(`http://127.0.0.1:${apiInternalPort}/health`)
    await waitHttp(`http://127.0.0.1:${runtimePort}/internal/prompt`)
    await waitHttp(`http://127.0.0.1:${channelsPort}/health`)
    await waitHttp(`http://127.0.0.1:${channelsInternalPort}/health`)
    await waitHttp(`http://localhost:${webPort}`)
  } catch (e) { await stop(); throw new Error(`${(e as Error).message}\n${out.slice(-4000)}`) }
  return { ownerUrl: owner, webUrl: `http://localhost:${webPort}`, apiUrl: `http://127.0.0.1:${apiPort}`, channelsUrl: `http://127.0.0.1:${channelsPort}`, outboxFile: resolve(dataDir, 'outbox.jsonl'), stop, logs: () => out }
}
