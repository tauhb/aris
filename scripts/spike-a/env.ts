// THROWAWAY: mã đo của Spike A (docs/spike-a-run-song-song.md). Không dùng lại trong sản phẩm.
// Dựng DB tạm t_*, model giả và dữ liệu mẫu: một space, N bot, mỗi bot một thread riêng của chủ.
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '../../packages/testkit/src/index.ts'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '../../packages/db/src/index.ts'

export interface Env { t: TestDatabase; db: Db; end: () => Promise<void>; mock: MockGateway; master: Buffer }

export async function setupEnv(master = randomBytes(32)): Promise<Env> {
  const t = await createTestDatabase()
  await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl)
  const mock = await startMockGateway()
  return { t, db: c.db, end: () => c.pool.end(), mock, master }
}

export async function seed(e: Env, bots: number, mode: 'ask' | 'auto' | 'never' = 'never') {
  const { db, master, mock } = e
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S1', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  for (let i = 1; i <= bots; i++) {
    await db.insert(schema.bot).values({ id: `b${i}`, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `Bot ${i}`, modelProvider: 'c1', modelId: 'mock-a', approvalMode: mode })
    await db.insert(schema.thread).values({ id: `th${i}`, orgId: 'o1', spaceId: 's1', botId: `b${i}` })
  }
}

/** RSS (MB) của một tiến trình cộng mọi tiến trình con cháu. */
export function treeRssMb(root: number): { mb: number; procs: number } {
  const out = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' })
  const rows = out.trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number) as [number, number, number])
  const kids = new Map<number, number[]>()
  for (const [pid, ppid] of rows) kids.set(ppid, [...(kids.get(ppid) ?? []), pid])
  const rss = new Map(rows.map(([pid, , r]) => [pid, r]))
  let kb = 0, procs = 0
  const stack = [root]
  while (stack.length) { const p = stack.pop()!; if (!rss.has(p)) continue; kb += rss.get(p)!; procs++; stack.push(...(kids.get(p) ?? [])) }
  return { mb: Math.round(kb / 1024), procs }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
export const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]! : NaN }
