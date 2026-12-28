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

test('0046 giữ nguyên bot đang chạy bằng Codex và phiên đã lưu', async () => {
  const t = await createTestDatabase()
  const { db, pool } = createDb(t.ownerUrl, 1)
  try {
    // Chỉ chạy tới 0045: chép thư mục và cắt journal.
    const old = mkdtempSync(join(tmpdir(), 'aris-migrate-'))
    cpSync(FOLDER, old, { recursive: true })
    const journal = JSON.parse(readFileSync(join(old, 'meta/_journal.json'), 'utf8'))
    const at = journal.entries.findIndex((e: { tag: string }) => e.tag.startsWith('0046'))
    journal.entries = journal.entries.slice(0, at)
    writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal))
    await migrate(db, { migrationsFolder: old })

    await db.execute(sql`insert into "user" (id, name, email) values ('u1', 'U', 'u@x.vn')`)
    await db.execute(sql`insert into organization (id, name, slug) values ('o1', 'O', 'o1')`)
    await db.execute(sql`insert into space (id, org_id, name, owner_id) values ('s1', 'o1', 'S', 'u1')`)
    await db.execute(sql`insert into computer (id, org_id, space_id) values ('c1', 'o1', 's1')`)
    await db.execute(sql`insert into bot (id, org_id, space_id, owner_id, name, engine, codex_computer_id, codex_model) values ('codex', 'o1', 's1', 'u1', 'A', 'codex', 'c1', 'gpt-6-luna')`)
    await db.execute(sql`insert into bot (id, org_id, space_id, owner_id, name) values ('thuong', 'o1', 's1', 'u1', 'B')`)
    await db.execute(sql`insert into bot_codex_session (bot_id, org_id, thread_id) values ('codex', 'o1', 't1')`)

    await migrate(db, { migrationsFolder: FOLDER })

    const bots = (await db.execute(sql`select id, engine, agent, agent_computer_id, agent_model from bot order by id`)).rows
    expect(bots).toEqual([
      { id: 'codex', engine: 'agent', agent: 'codex', agent_computer_id: 'c1', agent_model: 'gpt-6-luna' },
      { id: 'thuong', engine: 'dsh', agent: null, agent_computer_id: null, agent_model: null },
    ])
    expect((await db.execute(sql`select bot_id, thread_id from bot_agent_session`)).rows).toEqual([{ bot_id: 'codex', thread_id: 't1' }])
  } finally { await pool.end(); await t.drop() }
})
