import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, type Db } from '../src/index.ts'

const LOWER = 'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'
const PLAIN = 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd'

let t: TestDatabase, db: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); db = s.db; ends.push(() => s.pool.end())
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('aris_fold bỏ dấu đủ bảng chữ tiếng Việt, cả chữ hoa, và về chữ thường', async () => {
  const one = async (s: string) => (await db.execute(sql`select aris_fold(${s}) as v`)).rows[0]!.v as string
  expect(await one(LOWER)).toBe(PLAIN)
  expect(await one(LOWER.toUpperCase())).toBe(PLAIN)
  expect(await one('Nguyễn Thu Hà')).toBe('nguyen thu ha')
  expect(await one('ĐẶNG Văn Bình')).toBe('dang van binh')
  // Tên ghép dấu rời (NFD, hay gặp từ Zalo) cũng gập được.
  expect(await one('Nguyễn'.normalize('NFD'))).toBe('nguyen')
  expect(await one(null as unknown as string)).toBe('')
})
