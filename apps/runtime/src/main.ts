import { selfFromEnv, warnIfSelfMissing } from '@aris/contracts/source-egress'
import { lookup as dnsLookup } from 'node:dns/promises'
import { isBlockedIp } from '@aris/contracts/model-egress'
import { createDb, parseMasterKey } from '@aris/db'
import { internalHost } from '@aris/contracts/internal-host'
import { startRuntime } from './index.ts'
import { runnerUidBase } from './runner-user.ts'
import { CONNECTOR_NET } from './connectors/service.ts'
import { WEB_NET } from './web-fetch.ts'

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`thiếu ${k}`); return v }
const ms = (k: string) => (Number(process.env[k]) > 0 ? Number(process.env[k]) : undefined)
warnIfSelfMissing()
const { db } = createDb(need('DATABASE_URL'))
// Chỉ e2e: ARIS_KB_SYNC_WEB_HOSTS=host1,host2:port đóng vai trang công khai ở 127.0.0.1 cho đồng bộ website của Kho.
const e2eHosts = process.env.ARIS_E2E === '1' ? (process.env.ARIS_KB_SYNC_WEB_HOSTS ?? '').split(',').map((x) => x.trim()).filter(Boolean) : []
const kbSyncWeb = e2eHosts.length ? (() => {
  const hosts = new Set(e2eHosts.map((h) => h.split(':')[0]!)), ports = e2eHosts.flatMap((h) => (h.includes(':') ? [Number(h.split(':')[1])] : [])).filter((n) => n > 0)
  return {
    lookup: async (h: string) => (hosts.has(h) ? ['127.0.0.1'] : (await dnsLookup(h, { all: true })).map((a) => a.address)),
    ports: [80, 443, ...ports], isBlocked: (ip: string) => ip !== '127.0.0.1' && isBlockedIp(ip),
  }
})() : null
const composioUrl = process.env.ARIS_COMPOSIO_URL || undefined
const google = process.env.ARIS_GOOGLE_TOKEN_URL || process.env.ARIS_GOOGLE_MCP_GMAIL_URL || process.env.ARIS_GOOGLE_MCP_CALENDAR_URL ? {
  tokenUrl: process.env.ARIS_GOOGLE_TOKEN_URL || undefined,
  mcpUrls: { ...(process.env.ARIS_GOOGLE_MCP_GMAIL_URL ? { google_gmail: process.env.ARIS_GOOGLE_MCP_GMAIL_URL } : {}), ...(process.env.ARIS_GOOGLE_MCP_CALENDAR_URL ? { google_calendar: process.env.ARIS_GOOGLE_MCP_CALENDAR_URL } : {}) },
} : undefined
// Chỉ e2e (NC25a), bật khi có cả ARIS_E2E=1 và ARIS_E2E_MCP_PORT (cổng máy chủ MCP giả nghe ở 127.0.0.1); không bao giờ đặt ở production.
// Đúng một tên E2E_MCP_HOST (khớp chứng chỉ tự ký của MCP giả) được trỏ về loopback, dưới dạng địa chỉ IPv6 ánh xạ E2E_MCP_IP; chỉ đúng địa chỉ đó
// được miễn luật chặn, và chỉ mở thêm đúng cổng đó. Tên khác phân giải ra loopback (kể cả ra chính E2E_MCP_IP) và IP ghi thẳng trong URL vẫn bị chặn.
const E2E_MCP_HOST = 'api.test.vn', E2E_MCP_IP = '::ffff:127.0.0.1'
const mcpPort = process.env.ARIS_E2E === '1' ? Number(process.env.ARIS_E2E_MCP_PORT) : 0
if (mcpPort > 0) console.warn(`[aris] CHẾ ĐỘ E2E: connector được gọi ${E2E_MCP_HOST} → 127.0.0.1:${mcpPort} (MCP giả). Không dùng ở production.`)
const connectorNet = mcpPort > 0 ? {
  ...CONNECTOR_NET, ...(composioUrl ? { composio: { baseUrl: composioUrl } } : {}), ...(google ? { google } : {}),
  lookup: async (h: string) => {
    if (h === E2E_MCP_HOST) return [E2E_MCP_IP]
    const ips = (await dnsLookup(h, { all: true })).map((a) => a.address)
    return ips.map((ip) => (ip === E2E_MCP_IP ? '127.0.0.1' : ip)) // tên lạ trỏ về E2E_MCP_IP: đổi sang dạng thường để luật chặn bắt
  },
  ports: [443, mcpPort], isBlocked: (ip: string) => ip !== E2E_MCP_IP && isBlockedIp(ip),
} : null
const rt = await startRuntime({
  db, master: parseMasterKey(need('ARIS_MASTER_KEY')), dataDir: need('ARIS_DATA_DIR'), runnerUidBase: runnerUidBase(process.env), internalHost: internalHost(),
  mail: { smtpUrl: process.env.ARIS_SMTP_URL || undefined, from: process.env.ARIS_MAIL_FROM ?? 'aris <no-reply@localhost>', outboxFile: process.env.ARIS_MAIL_OUTBOX || undefined },
  gatewayUrl: need('ARIS_GATEWAY_URL'), internalSecret: need('ARIS_INTERNAL_SECRET'), port: Number(process.env.PORT ?? 3200), baseUrl: process.env.ARIS_BASE_URL || undefined, appOrigin: process.env.ARIS_APP_ORIGIN || undefined,
  sourceSelf: selfFromEnv(process.env), maxRunners: ms('ARIS_MAX_RUNNERS'), routineTickMs: ms('ARIS_ROUTINE_TICK_MS'), workflowMailMs: ms('ARIS_WORKFLOW_MAIL_MS'), kbLibrarianTickMs: ms('ARIS_KB_LIBRARIAN_TICK_MS'), composioUrl,
  searchUrls: { brave: process.env.ARIS_BRAVE_URL || undefined, tavily: process.env.ARIS_TAVILY_URL || undefined },
  google,
  ...(kbSyncWeb || connectorNet ? { testing: { ...(kbSyncWeb ? { kbSyncNets: { web: { ...WEB_NET, ...kbSyncWeb } } } : {}), ...(connectorNet ? { connectorNet } : {}) } } : {}),
  computers: {
    provider: process.env.ARIS_COMPUTER_PROVIDER === 'process' ? 'process' : 'docker',
    handListen: process.env.ARIS_HAND_LISTEN ?? '127.0.0.1:3330',
    handUrlForContainers: process.env.ARIS_HAND_URL_FOR_CONTAINERS, handBin: process.env.ARIS_HAND_BIN, image: process.env.ARIS_COMPUTER_IMAGE,
    egressImage: process.env.ARIS_EGRESS_IMAGE, egressName: process.env.ARIS_EGRESS_NAME, egressNetwork: process.env.ARIS_EGRESS_NETWORK,
    ram: { totalMb: ms('ARIS_COMPUTER_RAM_MB') },
    idle: { screenMs: ms('ARIS_COMPUTER_IDLE_SCREEN_MS'), machineMs: ms('ARIS_COMPUTER_IDLE_MACHINE_MS') },
  },
})
console.log(`aris runtime: internal ${rt.internalUrl}, hub ${rt.hubUrl}`)
const shutdown = async () => { await rt.close(); process.exit(0) }
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown)
