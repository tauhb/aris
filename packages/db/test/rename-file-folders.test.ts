// Migration đổi slug thư mục tệp: chạy migration tới ngay trước nó, chèn dữ liệu cũ, rồi chạy tiếp.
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

test('file.folder đổi sang tên mới, tên cũ bị CHECK từ chối', async () => {
  const t = await createTestDatabase()
  const { db, pool } = createDb(t.ownerUrl, 1)
  try {
    const old = mkdtempSync(join(tmpdir(), 'aris-migrate-'))
    cpSync(FOLDER, old, { recursive: true })
    const journal = JSON.parse(readFileSync(join(old, 'meta/_journal.json'), 'utf8'))
    const at = journal.entries.findIndex((e: { tag: string }) => e.tag.endsWith('_rename_file_folders'))
    expect(at).toBeGreaterThan(0)
    journal.entries = journal.entries.slice(0, at)
    writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal))
    await migrate(db, { migrationsFolder: old })

    await db.execute(sql`insert into "user" (id, name, email) values ('minh', 'Minh', 'm@x.vn')`)
    await db.execute(sql`insert into organization (id, name, slug) values ('o1', 'O', 'o1')`)
    await db.execute(sql`insert into space (id, org_id, name, owner_id) values ('s1', 'o1', 'Kho', 'minh')`)
    await db.execute(sql`insert into bot (id, org_id, space_id, owner_id, name) values ('kho', 'o1', 's1', 'minh', 'Kho')`)
    await db.execute(sql`insert into file (id, org_id, space_id, bot_id, name, mime, size, data, folder) values
      ('f1', 'o1', 's1', 'kho', 'a', 'text/plain', 1, 'x', 'cho-khach'), ('f2', 'o1', 's1', 'kho', 'b', 'text/plain', 1, 'x', 'tu-khach'),
      ('f3', 'o1', 's1', 'kho', 'c', 'text/plain', 1, 'x', 'trang-app'), ('f4', 'o1', 's1', null, 'd', 'text/plain', 1, 'x', 'bang'),
      ('f5', 'o1', 's1', 'kho', 'e', 'text/plain', 1, 'x', null)`)

    await migrate(db, { migrationsFolder: FOLDER })

    expect((await db.execute(sql`select id, folder from file order by id`)).rows).toEqual([
      { id: 'f1', folder: 'guest-docs' }, { id: 'f2', folder: 'guest-uploads' }, { id: 'f3', folder: 'app-page' }, { id: 'f4', folder: 'table' }, { id: 'f5', folder: null },
    ])
    await expect(db.execute(sql`update file set folder = 'cho-khach' where id = 'f1'`)).rejects.toThrow()
    await expect(db.execute(sql`update file set bot_id = null where id = 'f5'`)).rejects.toThrow()
  } finally { await pool.end(); await t.drop() }
})
