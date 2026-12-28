import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

// NC6: image có pgvector; tên container mới để không đụng container cũ các nhánh khác đang dùng.
const CONTAINER = 'aris-test-pgv'
const PASSWORD = 'aris'

export interface TestDatabase { ownerUrl: string; appUrl: string; name: string; drop(): Promise<void> }

const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim()

function ensureContainer(): number {
  const running = docker(['ps', '-q', '--filter', `name=^${CONTAINER}$`])
  if (!running) {
    const exists = docker(['ps', '-aq', '--filter', `name=^${CONTAINER}$`])
    if (exists) docker(['start', CONTAINER])
    else docker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASSWORD}`, '-p', '127.0.0.1::5432', 'pgvector/pgvector:pg16'])
  }
  return Number(docker(['port', CONTAINER, '5432']).split(':').at(-1))
}

async function waitReady(url: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const c = new pg.Client({ connectionString: url })
    try { await c.connect(); await c.end(); return } catch { await new Promise((r) => setTimeout(r, 500)) }
  }
  throw new Error('Postgres test không sẵn sàng sau 30 giây')
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const port = ensureContainer()
  const admin = `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/postgres`
  await waitReady(admin)
  const name = `t_${randomUUID().replaceAll('-', '').slice(0, 8)}`
  const c = new pg.Client({ connectionString: admin })
  await c.connect()
  await c.query(`do $$ begin
    if not exists (select from pg_roles where rolname = 'aris_app') then
      create role aris_app login password 'aris_app' nobypassrls;
    end if; end $$`)
  await c.query(`create database ${name}`)
  await c.end()
  return {
    name,
    ownerUrl: `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/${name}`,
    appUrl: `postgres://aris_app:aris_app@127.0.0.1:${port}/${name}`,
    async drop() {
      const d = new pg.Client({ connectionString: admin })
      await d.connect()
      await d.query(`drop database if exists ${name} with (force)`)
      await d.end()
    },
  }
}
