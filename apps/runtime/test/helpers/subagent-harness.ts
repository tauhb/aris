// Dựng runtime thật, gateway giả và một bot cho các test subagent. Thẻ duyệt và thẻ subagent được ghi lại theo thứ tự.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import { expect, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type RecordedRequest } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal } from '@aris/db'
import { startRuntime, type RuntimeOptions } from '../../src/index.ts'
import { privateSession } from '../../src/session-key.ts'

export async function startSubagentHarness(opts: Partial<Pick<RuntimeOptions, 'turnTimeoutMs' | 'idleMs' | 'sweepMs'>> = {}) {
  const master = randomBytes(32)
  const t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); const db = c.db
  const mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm-u1', organizationId: 'o1', userId: 'u1', role: 'member' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', instructions: 'MAU_CHI_DAN_RIENG', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  const rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-subagent-')), gatewayUrl: mock.url, internalSecret: 's', routineTickMs: 3_600_000, ...opts })
  const cards: Array<Record<string, any>> = []
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (b, r, card, ...rest) => { cards.push(card); return post(b, r, card, ...rest) })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
  const updIf = rt.projector.updateCardIf.bind(rt.projector)
  vi.spyOn(rt.projector, 'updateCardIf').mockImplementation(async (m, next) => { let to: Record<string, unknown> | undefined; const won = await updIf(m, (c) => (to = next(c))); if (won && to) cards.push(to); return won })

  const until = (f: () => boolean | Promise<boolean>, timeout = 30_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })
  const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
  const childAsked = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.startsWith(text)
  /** Luật chỉ khớp một lần: session của bot dùng chung giữa các test nên điều kiện theo lịch sử dễ khớp lại. */
  const once = (when: (r: RecordedRequest) => boolean) => { let used = false; return (r: RecordedRequest) => { if (used || !when(r)) return false; used = true; return true } }
  const giao = (ask: string, task: string) => mock.script({ when: said(ask), reply: { toolCall: { name: 'subagent', args: { description: task, prompt: task } } } })
  const prompt = async (id: string, text: string, floor?: 'ask') => {
    await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', ...(floor ? { approvalFloor: floor } : {}) })
    await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode: 'followup' })
  }
  const runOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]
  const runIs = (id: string, status: string) => until(async () => (await runOf(id))?.status === status)
  const waitingCard = (tool: string, from: number) => until(() => cards.slice(from).some((x) => x.kind === 'tool-approval' && x.tool === tool && x.state === 'waiting'))
  const cardOf = (tool: string, from: number) => cards.slice(from).find((x) => x.kind === 'tool-approval' && x.tool === tool && x.state === 'waiting')!
  const childOf = async (task: string) => {
    await until(() => cards.some((x) => x.kind === 'subagent' && x.task === task))
    return cards.find((x) => x.kind === 'subagent' && x.task === task)!.childId as string
  }
  const setMode = (mode: 'ask' | 'auto' | 'never') => db.update(schema.bot).set({ approvalMode: mode }).where(eq(schema.bot.id, 'b1'))
  /** Chờ bot và mọi con yên hẳn: session dùng chung, thông báo của con còn sót sẽ lẫn vào câu của test sau. */
  const quiet = async () => {
    const calm = async () => {
      const last = new Map(cards.filter((x) => x.kind === 'subagent').map((x) => [x.childId, x.state]))
      const busy = await db.select({ id: schema.run.id }).from(schema.run).where(inArray(schema.run.status, ['queued', 'running']))
      return !busy.length && ![...last.values()].includes('running')
    }
    await until(calm, 60_000)
    await new Promise((r) => setTimeout(r, 500))
    await until(calm, 60_000)
  }
  const close = async () => { await rt.close(); await mock.close(); await c.pool.end(); await t.drop() }
  return { db, master, rt, mock, cards, until, said, childAsked, once, giao, prompt, runOf, runIs, waitingCard, cardOf, childOf, setMode, quiet, close }
}
