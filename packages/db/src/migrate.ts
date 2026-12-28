import { fileURLToPath } from 'node:url'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { createDb } from './client.ts'

const MIGRATIONS = fileURLToPath(new URL('../drizzle', import.meta.url))

export async function runMigrations(ownerUrl: string): Promise<void> {
  const { db, pool } = createDb(ownerUrl, 1)
  try { await migrate(db, { migrationsFolder: MIGRATIONS }) } finally { await pool.end() }
}
