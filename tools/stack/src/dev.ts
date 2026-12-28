import { resolve } from 'node:path'
import { ensureComposeDb } from './compose.ts'
import { startStack } from './index.ts'

// Dev: có DATABASE_URL/APP_DATABASE_URL thì dùng; không thì Postgres của compose.yaml (dữ liệu giữ lại). Khoá lưu ở .env.dev (không commit).
const db = process.env.DATABASE_URL && process.env.APP_DATABASE_URL
  ? { ownerUrl: process.env.DATABASE_URL, appUrl: process.env.APP_DATABASE_URL }
  : await ensureComposeDb()
const s = await startStack({ dbUrlOwner: db.ownerUrl, dbUrlApp: db.appUrl, envFile: resolve(import.meta.dirname, '../../../.env.dev') })
console.log(`aris đang chạy: ${s.webUrl}  (api ${s.apiUrl})`)
console.log(`Mã đăng nhập gửi qua email (dev) nằm ở ${s.outboxFile}`)
console.log(`channels ${s.channelsUrl} (webhook công khai: ARIS_CHANNELS_PUBLIC_URL)`)
const stop = async () => { await s.stop(); process.exit(0) }
process.on('SIGINT', stop); process.on('SIGTERM', stop)
