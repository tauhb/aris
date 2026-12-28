import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { expect, test } from 'vitest'
import { createTestDatabase } from '@aris/testkit'
import { createDb } from '../src/index.ts'

const FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url))

test('0049 gán thread, lượt, ghi chú cũ cho chủ bot; người khác đọc lại từ đầu', async () => {
  const t = await createTestDatabase()
  const { db, pool } = createDb(t.ownerUrl, 1)
  try {
    // Chỉ chạy tới 0048: chép thư mục và cắt journal.
    const old = mkdtempSync(join(tmpdir(), 'aris-migrate-'))
    cpSync(FOLDER, old, { recursive: true })
    const journal = JSON.parse(readFileSync(join(old, 'meta/_journal.json'), 'utf8'))
    const at = journal.entries.findIndex((e: { tag: string }) => e.tag.startsWith('0049'))
    expect(at).toBeGreaterThan(0)
    journal.entries = journal.entries.slice(0, at)
    writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal))
    await migrate(db, { migrationsFolder: old })

    await db.execute(sql`insert into "user" (id, name, email) values ('minh', 'Minh Anh', 'm@x.vn'), ('lan', 'Lan', 'l@x.vn')`)
    await db.execute(sql`insert into organization (id, name, slug) values ('o1', 'O', 'o1')`)
    await db.execute(sql`insert into space (id, org_id, name, owner_id) values ('s1', 'o1', 'Kho', 'minh')`)
    await db.execute(sql`insert into bot (id, org_id, space_id, owner_id, name) values ('kho', 'o1', 's1', 'minh', 'Kho nhập')`)
    await db.execute(sql`insert into thread (id, org_id, space_id, bot_id) values ('th-kho', 'o1', 's1', 'kho')`)
    await db.execute(sql`insert into thread (id, org_id, space_id, bot_id, kind) values ('th-nhom', 'o1', 's1', null, 'group')`)
    await db.execute(sql`insert into run (id, org_id, space_id, thread_id, bot_id) values ('r1', 'o1', 's1', 'th-kho', 'kho'), ('r2', 'o1', 's1', 'th-nhom', 'kho')`)
    await db.execute(sql`insert into memory_document (id, org_id, space_id, scope, bot_id, body, updated_by) values ('m1', 'o1', 's1', 'bot', 'kho', 'x', 'user:minh'), ('m2', 'o1', 's1', 'shared', null, 'y', 'user:minh')`)
    await db.execute(sql`insert into bot_user_state (user_id, bot_id, org_id, space_id, last_read_seq) values ('minh', 'kho', 'o1', 's1', 7), ('lan', 'kho', 'o1', 's1', 7)`)

    await migrate(db, { migrationsFolder: FOLDER })

    expect((await db.execute(sql`select id, user_id, segment from thread order by id`)).rows).toEqual([
      { id: 'th-kho', user_id: 'minh', segment: 1 }, { id: 'th-nhom', user_id: null, segment: 1 },
    ])
    expect((await db.execute(sql`select id, user_id from run order by id`)).rows).toEqual([{ id: 'r1', user_id: 'minh' }, { id: 'r2', user_id: null }])
    expect((await db.execute(sql`select id, user_id from memory_document order by id`)).rows).toEqual([{ id: 'm1', user_id: 'minh' }, { id: 'm2', user_id: null }])
    expect((await db.execute(sql`select user_id, last_read_seq from bot_user_state order by user_id`)).rows).toEqual([
      { user_id: 'lan', last_read_seq: '0' }, { user_id: 'minh', last_read_seq: '7' },
    ])
    // Một thread mỗi (bot, người); người khác có thread riêng được.
    await db.execute(sql`insert into thread (id, org_id, space_id, bot_id, user_id) values ('th-lan', 'o1', 's1', 'kho', 'lan')`)
    // Drizzle bọc lỗi Postgres trong "Failed query"; tên ràng buộc nằm ở cause.
    const err = await db.execute(sql`insert into thread (id, org_id, space_id, bot_id, user_id) values ('th-lan2', 'o1', 's1', 'kho', 'lan')`).catch((e) => e)
    expect(String(err?.cause?.message ?? err)).toMatch(/thread_bot_user_uidx/)
  } finally { await pool.end(); await t.drop() }
})
