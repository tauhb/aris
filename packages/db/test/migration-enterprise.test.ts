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

test('0056 quy usage_record cũ (chưa có user_id) về chủ bot lúc migrate', async () => {
  const t = await createTestDatabase()
  const { db, pool } = createDb(t.ownerUrl, 1)
  try {
    // Chỉ chạy tới 0055: chép thư mục và cắt journal.
    const old = mkdtempSync(join(tmpdir(), 'aris-migrate-'))
    cpSync(FOLDER, old, { recursive: true })
    const journal = JSON.parse(readFileSync(join(old, 'meta/_journal.json'), 'utf8'))
    const at = journal.entries.findIndex((e: { tag: string }) => e.tag.startsWith('0056'))
    expect(at).toBeGreaterThan(0)
    journal.entries = journal.entries.slice(0, at)
    writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal))
    await migrate(db, { migrationsFolder: old })

    await db.execute(sql`insert into "user" (id, name, email) values ('minh', 'Minh', 'm@x.vn'), ('lan', 'Lan', 'l@x.vn')`)
    await db.execute(sql`insert into organization (id, name, slug) values ('o1', 'O', 'o1')`)
    await db.execute(sql`insert into space (id, org_id, name, owner_id) values ('s1', 'o1', 'Kho', 'minh')`)
    await db.execute(sql`insert into bot (id, org_id, space_id, owner_id, name) values ('kho', 'o1', 's1', 'minh', 'Kho'), ('ban', 'o1', 's1', 'lan', 'Bán')`)
    await db.execute(sql`insert into usage_record (id, org_id, space_id, bot_id, model, input_tokens, output_tokens) values
      ('u1', 'o1', 's1', 'kho', 'm', 1, 1), ('u2', 'o1', 's1', 'ban', 'm', 1, 1), ('u3', 'o1', 's1', 'da-xoa', 'm', 1, 1)`)

    await migrate(db, { migrationsFolder: FOLDER })

    expect((await db.execute(sql`select id, user_id from usage_record order by id`)).rows).toEqual([
      { id: 'u1', user_id: 'minh' }, { id: 'u2', user_id: 'lan' }, { id: 'u3', user_id: null },
    ])
  } finally { await pool.end(); await t.drop() }
})
