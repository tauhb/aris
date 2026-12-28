import pg from 'pg'
import { expect, test } from 'vitest'
import { ensureComposeDb } from '../src/compose.ts'

test('compose dựng Postgres có role aris_app; dữ liệu còn sau lần gọi thứ hai', async () => {
  const a = await ensureComposeDb()
  const c = new pg.Client({ connectionString: a.ownerUrl }); await c.connect()
  await c.query('create table if not exists _compose_probe (v text)'); await c.query("insert into _compose_probe values ('con')")
  await c.end()
  const b = await ensureComposeDb()
  const d = new pg.Client({ connectionString: b.ownerUrl }); await d.connect()
  expect((await d.query('select v from _compose_probe')).rows.at(-1).v).toBe('con')
  await d.query('drop table _compose_probe'); await d.end()
  const app = new pg.Client({ connectionString: b.appUrl }); await app.connect(); await app.end()
}, 120_000)
