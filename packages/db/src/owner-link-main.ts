// `arisctl owner-link`: in một liên kết nhận quyền chủ. Đã có chủ thì thoát mã 3.
import { createDb } from './client.ts'
import { createOwnerClaim, OwnerExistsError } from './owner-claim.ts'

const url = process.env.DATABASE_URL, base = process.env.ARIS_BASE_URL
if (!url || !base) throw new Error('thiếu DATABASE_URL hoặc ARIS_BASE_URL')
const { db, pool } = createDb(url, 1)
try {
  console.log(`${base.replace(/\/+$/, '')}/sign-up#claim=${await createOwnerClaim(db)}`)
} catch (e) {
  if (!(e instanceof OwnerExistsError)) throw e
  console.error(e.message)
  process.exitCode = 3
} finally { await pool.end() }
