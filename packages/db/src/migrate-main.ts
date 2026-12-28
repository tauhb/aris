// Lệnh chạy một lần của bản cài: tạo role ứng dụng rồi chạy migration. Không in URL: URL có mật khẩu.
import { ensureAppRole } from './app-role.ts'
import { runMigrations } from './migrate.ts'

/** Migration cấp quyền cho đúng tên role này. */
const APP_ROLE = 'aris_app'

const owner = process.env.DATABASE_URL, app = process.env.APP_DATABASE_URL
if (!owner || !app) throw new Error('thiếu DATABASE_URL hoặc APP_DATABASE_URL')
if (new URL(app).username !== APP_ROLE) throw new Error(`APP_DATABASE_URL phải dùng role ${APP_ROLE}`)
// Role có trước: migration GRANT cho nó.
await ensureAppRole(owner, app)
await runMigrations(owner)
console.log('aris migrate: xong')
