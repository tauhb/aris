// Migration đổi added_by của trang wiki: chạy migration tới ngay trước nó, chèn dữ liệu cũ, rồi chạy tiếp.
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

test("kb_source.added_by 'thu-thu' đổi thành 'librarian', người thêm khác giữ nguyên, chạy lại không đổi", async () => {
  const t = await createTestDatabase()
  const { db, pool } = createDb(t.ownerUrl, 1)
  try {
    const old = mkdtempSync(join(tmpdir(), 'aris-migrate-'))
    cpSync(FOLDER, old, { recursive: true })
    const journal = JSON.parse(readFileSync(join(old, 'meta/_journal.json'), 'utf8'))
    const at = journal.entries.findIndex((e: { tag: string }) => e.tag.endsWith('_rename_librarian_added_by'))
    expect(at).toBeGreaterThan(0)
    journal.entries = journal.entries.slice(0, at)
    writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal))
    await migrate(db, { migrationsFolder: old })

    await db.execute(sql`insert into "user" (id, name, email) values ('minh', 'Minh', 'm@x.vn')`)
    await db.execute(sql`insert into organization (id, name, slug) values ('o1', 'O', 'o1')`)
    await db.execute(sql`insert into space (id, org_id, name, owner_id) values ('s1', 'o1', 'Kho', 'minh')`)
    await db.execute(sql`insert into kb_collection (id, org_id, scope, space_id, name, created_by) values ('k1', 'o1', 'space', 's1', 'Sổ tay', 'minh')`)
    await db.execute(sql`insert into kb_source (id, org_id, collection_id, space_id, kind, title, added_by) values
      ('p1', 'o1', 'k1', 's1', 'page', 'Trang', 'thu-thu'), ('n1', 'o1', 'k1', 's1', 'note', 'Ghi chú', 'minh')`)

    await migrate(db, { migrationsFolder: FOLDER })
    const rows = () => db.execute(sql`select id, added_by from kb_source order by id`).then((r) => r.rows)
    const want = [{ id: 'n1', added_by: 'minh' }, { id: 'p1', added_by: 'librarian' }]
    expect(await rows()).toEqual(want)
    await db.execute(sql.raw(readFileSync(join(FOLDER, '0106_rename_librarian_added_by.sql'), 'utf8')))
    expect(await rows()).toEqual(want)
  } finally { await pool.end(); await t.drop() }
})
