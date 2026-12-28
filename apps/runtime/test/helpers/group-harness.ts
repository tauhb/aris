import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, desc, eq } from 'drizzle-orm'
import { expect, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type RecordedRequest } from '@aris/testkit'
import { addBotMessage, appendMessage, asksOfRun, createDb, createGroup, groupOfThread, listEvents, listMessages, newWrappedSpaceKey, open, runMigrations, schema, seal, unwrapSpaceKey, type ProductEvent } from '@aris/db'
import { MAX_RUNS_PER_CHAIN } from '../../src/bots/messages.ts'
import { startRuntime, type RuntimeOptions } from '../../src/index.ts'
import { sessionDirName, sessionsRoots } from '../../src/session-dirs.ts'
import { groupSession, privateSession, type SessionKey } from '../../src/session-key.ts'
import { handBin } from '../hand-bin.ts'

/** Chuỗi model của An khi `fallbackModel`: model chính (treo trong kịch bản) rồi model dự phòng. */
export const FALLBACK_MODELS = { main: 'mock/chinh', backup: 'mock/phu' } as const

export const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text

/** Một space, hai bot (b1 tự duyệt, b2 hỏi duyệt), một nhóm của hai bot đó, và runtime thật chạy trên mock gateway. */
export async function startGroupHarness(o: { peopleInSpace?: number; sweepMs?: number; /** Bot cùng space nhưng không ở trong nhóm: [id, tên]. */ extraBots?: Array<[string, string]>; /** Bot thêm vào nhóm ngoài b1, b2: [id, tên]. */ groupBots?: Array<[string, string]>; /** Móc test của runtime (mạng web_fetch giả…). */ testing?: RuntimeOptions['testing'];
  /** NC5: An có chuỗi hai model (`FALLBACK_MODELS`), báo kẹt sau 300 ms và chờ token đầu tối đa 20 giây. */ fallbackModel?: boolean;
  /** Chạy model thật: gateway giả chuyển request lên `gatewayUrl` (OpenAI-compatible, gồm /v1) với tên model `model` và khoá `key` (nếu có), vẫn ghi lại mọi request. Cả ba bot dùng model này. */ live?: { gatewayUrl: string; model: string; key?: string } } = {}) {
  const master = randomBytes(32)
  /** Đồng hồ giả của BotMessages (testing.now): `advance(ms)` đẩy giờ đi; giờ ghi trong DB vẫn là giờ thật. */
  const clock = { t: Date.now(), advance(ms: number) { this.t += ms } }
  const t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl), db = c.db
  const mock = await startMockGateway(o.live ? { forward: { url: o.live.gatewayUrl, model: o.live.model, ...(o.live.key ? { key: o.live.key } : {}) } } : {})
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  if ((o.peopleInSpace ?? 1) > 1) {
    await db.insert(schema.user).values({ id: 'u2', name: 'U2', email: 'u2@x.vn' })
    await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' })
  }
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: [...new Set(['mock-a', 'mock-b', FALLBACK_MODELS.main, FALLBACK_MODELS.backup, ...(o.live ? [o.live.model] : [])])] })
  const mkBot = async (id: string, name: string, extra: Record<string, unknown> = {}) => {
    await db.insert(schema.bot).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name, instructions: `CHI-DAN-${name}`, modelProvider: 'c1', modelId: o.live?.model ?? 'mock-a', approvalMode: 'never', ...extra })
    await db.insert(schema.thread).values({ id: `th-${id}`, orgId: 'o1', spaceId: 's1', botId: id })
  }
  await mkBot('b1', 'An', o.fallbackModel ? { modelId: FALLBACK_MODELS.main } : {})
  if (o.fallbackModel) await db.insert(schema.botModel).values({ botId: 'b1', orgId: 'o1', position: 1, credentialId: 'c1', modelId: FALLBACK_MODELS.backup })
  await mkBot('b2', 'Binh', { approvalMode: 'ask' })
  for (const [id, name] of o.extraBots ?? []) await mkBot(id, name)
  for (const [id, name] of o.groupBots ?? []) await mkBot(id, name)
  const { threadId } = await db.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Nhóm', createdBy: 'u1', botIds: ['b1', 'b2', ...(o.groupBots ?? []).map(([id]) => id)] }))
  const dataDir = mkdtempSync(join(tmpdir(), 'aris-group-'))
  const extraDirs: string[] = []
  const newDir = () => { const d = mkdtempSync(join(tmpdir(), 'aris-group-')); extraDirs.push(d); return d }
  const runtimeOpts = (dir: string) => ({ db, master, dataDir: dir, gatewayUrl: mock.url, internalSecret: 'bi-mat', ...(o.fallbackModel ? { firstEventMs: 20_000, stuckMs: 300 } : {}), routineTickMs: 3_600_000, ...(o.sweepMs ? { sweepMs: o.sweepMs } : {}), computers: { provider: 'process' as const, handListen: '127.0.0.1:0', handBin: handBin() }, testing: { now: () => new Date(clock.t), ...o.testing } })
  const rt = await startRuntime(runtimeOpts(dataDir))
  // Bước dọn lúc khởi động chạy nền: chờ xong, kẻo nó đánh lỗi lượt 'running' mà test vừa ghi (máy bận thì nó chạy sau lần ghi đó).
  await rt.started
  let seq = 0
  const send = async (botId: string, thread: string, key: SessionKey, text: string) => {
    const id = `r${++seq}`
    await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: thread, botId })
    await rt.supervisor.prompt({ botId: key, runId: id, text, mode: 'followup' })
    return id
  }
  const statusOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status
  const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 50 })
  /** Chờ lượt completed; lượt lỗi thì báo ngay kèm lý do, không đợi hết giờ. */
  const done = async (id: string, timeout = 60_000) => {
    const end = Date.now() + timeout
    for (;;) {
      const [r] = await db.select({ status: schema.run.status, error: schema.run.error }).from(schema.run).where(eq(schema.run.id, id))
      if (r?.status === 'completed') return
      if (r?.status === 'failed') throw new Error(`lượt ${id} lỗi: ${JSON.stringify(r.error)}`)
      if (Date.now() > end) throw new Error(`lượt ${id} chưa xong sau ${timeout}ms, trạng thái ${r?.status}`)
      await new Promise((ok) => setTimeout(ok, 50))
    }
  }
  let n = 0
  /** Tin người trong thread nhóm. `runId`: lượt mà router gắn tin vào, như tin lái hay tin mở lượt. */
  const seedUser = (text: string, runId?: string) => db.transaction((tx) => appendMessage(tx, master, { threadId, role: 'user', blocks: [{ type: 'text', text }], authorId: 'u1', ...(runId ? { runId } : {}) }))
  /** Một lượt đã xong của bot và tin bot của lượt đó, như `appendMessage` của projector. */
  const seedBot = (botId: string, text: string, o: { tainted?: boolean; source?: string; floor?: 'ask' | 'never' } = {}) => db.transaction(async (tx) => {
    const id = `seed${++n}`
    await tx.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId, status: 'completed', tainted: !!o.tainted, taintSource: o.source ?? null, approvalFloor: o.floor ?? null })
    return appendMessage(tx, master, { threadId, role: 'bot', blocks: [{ type: 'text', text }], runId: id })
  })
  /** Tin người và một lượt `waiting` cho từng bot, như API ghi; `run_id` của tin là lượt đầu. Chưa gọi wake, như runtime chết ngay sau khi API ghi. */
  const seedWake = (text: string, bots: string[], trigger = 'user') => db.transaction(async (tx) => {
    const runIds = bots.map(() => `wake${++n}`)
    for (const [i, botId] of bots.entries()) await tx.insert(schema.run).values({ id: runIds[i]!, orgId: 'o1', spaceId: 's1', threadId, botId, status: 'waiting', trigger })
    const m = await appendMessage(tx, master, { threadId, role: 'user', blocks: [{ type: 'text', text }], runId: runIds[0], authorId: 'u1' })
    return { seq: m.seq, runIds }
  })
  /** Như `seedWake` rồi đánh thức từng bot bằng lượt mới. */
  const wakeUser = async (text: string, bots: string[], trigger = 'user') => {
    const w = await seedWake(text, bots, trigger)
    await rt.groups.wake({ threadId, seq: w.seq, wakes: bots.map((botId, i) => ({ botId, runId: w.runIds[i]!, mode: 'new' as const })) })
    return w
  }
  /** Tin người rồi lái lượt đang chạy của đúng một bot. */
  const steerUser = async (text: string, botId: string, runId: string) => {
    const m = await seedUser(text)
    await rt.groups.wake({ threadId, seq: m.seq, wakes: [{ botId, runId, mode: 'steer' }] })
    return m
  }
  /** Gọi bot.message từ một lượt dựng sẵn trong thread nhóm, rồi đọc lại hàng tin vừa ghi. */
  const sendInGroup = async (from: string, to: string, text: string, run: Partial<typeof schema.run.$inferInsert> = {}) => {
    // Lời gọi tool chỉ đến từ lượt còn sống: lượt dựng sẵn ở trạng thái đã kết thúc thì gửi lúc còn chạy rồi mới đóng, như lượt thật kết thúc sau lời gọi.
    const ended = !!run.status && ['completed', 'failed', 'cancelled'].includes(run.status)
    const [r] = await db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId, botId: from, ...run, ...(ended ? { status: 'running' } : {}) }).returning({ id: schema.run.id })
    const res = await rt.botMessages.handleCall('space:s1', { type: 'computer.call', callId: `send${++n}`, botId: from, session: groupSession(from, threadId), runId: r!.id, tool: 'bot.message', args: { to, text } } as never)
    if (ended) await db.update(schema.run).set({ status: run.status! }).where(eq(schema.run.id, r!.id))
    const [m] = await db.select({ id: schema.botMessage.id, toRunId: schema.botMessage.toRunId }).from(schema.botMessage).where(and(eq(schema.botMessage.fromRunId, r!.id), eq(schema.botMessage.kind, 'ask')))
    return { res, fromRunId: r!.id, messageId: m?.id as string, newRunId: m?.toRunId as string }
  }
  /** Như `sendInGroup`, từ lượt đã nhiễm và có sàn hỏi duyệt. */
  const sendFromTaintedRun = (from: string, to: string, text: string, source = 'web') => sendInGroup(from, to, text, { tainted: true, taintSource: source, approvalFloor: 'ask' })
  /** Dựng sẵn một chuỗi đã đủ trần số lượt rồi gửi từ lượt cuối của chuỗi. Hop còn trong trần, nên chỉ trần lượt chặn được. */
  const sendInFullChain = async (from: string, to: string) => {
    const last = `chain${++n}`
    const toId = (await db.select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.name, to)))[0]!.id
    let chainId: string | undefined
    for (let i = 0; i < MAX_RUNS_PER_CHAIN; i++) {
      const id = i === MAX_RUNS_PER_CHAIN - 1 ? last : `${last}-${i}`
      await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId: from, status: id === last ? 'running' : 'completed' })
      const m = await db.transaction((tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', chainId, hop: 1, kind: 'ask', fromBotId: toId, toBotId: from, fromRunId: null, toRunId: id, text: 'việc', at: new Date() }))
      chainId = m.chainId
    }
    return rt.botMessages.handleCall('space:s1', { type: 'computer.call', callId: `send${++n}`, botId: from, session: groupSession(from, threadId), runId: last, tool: 'bot.message', args: { to, text: 'thêm việc' } } as never)
  }
  /** Lượt `waiting` của bot nhận và hàng `handoff` từ bot chuyển, như `send` đã ghi; chưa gọi wake, như runtime chết ngay sau đó. */
  const seedHandoff = (from: string, to: string, text: string) => db.transaction(async (tx) => {
    const id = `handoff${++n}`
    await tx.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId: to, trigger: 'bot_message', status: 'waiting' })
    await addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'handoff', fromBotId: from, toBotId: to, fromRunId: null, toRunId: id, text, at: new Date() })
    return id
  })
  /** read_seq hiện tại của một thành viên. */
  const readSeq = async (botId: string) => (await db.select({ s: schema.groupMember.readSeq }).from(schema.groupMember).where(eq(schema.groupMember.botId, botId)))[0]!.s
  /** Sự kiện của thread nhóm thuộc một lượt. */
  const eventsOf = async (runId: string): Promise<ProductEvent[]> => {
    const all = await db.transaction((tx) => listEvents(tx, master, { threadId, afterSeq: 0, limit: 500 }))
    return all.map((e) => e.event).filter((e) => 'runId' in e && e.runId === runId)
  }
  /** Tiêu đề đã giải mã của lượt, null nếu chưa có. */
  const runTitle = async (runId: string) => {
    const [r] = await db.select({ title: schema.run.title }).from(schema.run).where(eq(schema.run.id, runId))
    if (!r?.title) return null
    const [k] = await db.select().from(schema.spaceKey).where(eq(schema.spaceKey.spaceId, 's1'))
    return open(unwrapSpaceKey(master, k!.wrappedKey, 's1'), r.title, `run_title:${runId}:s1`)
  }
  /** Ghi lại mọi tin supervisor gửi runner qua hub với đúng `type`: `sent()` để đọc, `restore()` gỡ spy. */
  const captureHub = (type: string) => {
    const hub = (rt.supervisor as unknown as { o: { hub: { send(scope: string, m: { type: string }): boolean } } }).o.hub
    const sent: Array<Record<string, unknown>> = []
    const orig = hub.send.bind(hub)
    const spy = vi.spyOn(hub, 'send').mockImplementation((scope, m) => { if (m.type === type) sent.push(m); return orig(scope, m) })
    return { sent: () => sent, restore: () => spy.mockRestore() }
  }
  const renameBot = (botId: string, name: string) => db.update(schema.bot).set({ name }).where(eq(schema.bot.id, botId))
  /**
   * Giữ hàng của phiên nhóm (bot, thread) bằng một lượt giả đang chạy ở cùng phiên: lượt mới vào hàng nằm chờ, chưa tới onStart.
   * `release` xoá lượt giả rồi xả hàng.
   */
  const holdQueue = async (botId: string, thread: string) => {
    const id = `hold${++n}`
    await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: thread, botId, status: 'running' })
    return { release: async () => { await db.delete(schema.run).where(eq(schema.run.id, id)); await rt.supervisor.settled(groupSession(botId, thread)) } }
  }
  /** Chờ tới khi đã có lời giao (`ask`) cho bot trong thread; trả lượt nhận. */
  const untilAsked = async (botId: string, thread: string) => {
    const m = schema.botMessage, r = schema.run
    let toRunId: string | undefined
    await until(async () => {
      const [x] = await db.select({ id: r.id }).from(m).innerJoin(r, eq(r.id, m.toRunId)).where(and(eq(m.kind, 'ask'), eq(m.toBotId, botId), eq(r.threadId, thread)))
      toRunId = x?.id
      return !!toRunId
    })
    return toRunId!
  }
  /** Nút Dừng của đúng bot chạy lượt trong nhóm, rồi chờ lượt kết thúc. */
  const cancelRun = async (runId: string) => {
    const [r] = await db.select({ botId: schema.run.botId, threadId: schema.run.threadId }).from(schema.run).where(eq(schema.run.id, runId))
    await rt.groups.stop({ threadId: r!.threadId, botId: r!.botId })
    await until(async () => ['cancelled', 'completed', 'failed'].includes((await statusOf(runId)) ?? ''))
  }
  /** Lượt của bot trong thread, cũ trước. */
  const runsOf = (botId: string, thread: string) => db.select().from(schema.run).where(and(eq(schema.run.botId, botId), eq(schema.run.threadId, thread))).orderBy(schema.run.createdAt)
  /** Tên thư mục session nhóm của cặp (bot, thread) trong mọi gốc sessions của dataDir. */
  const groupDirs = (botId: string, thread: string) => {
    const prefix = `bot-${sessionDirName(botId)}~007E${sessionDirName(thread)}~0023`
    return sessionsRoots(dataDir).flatMap((r) => readdirSync(r).filter((n) => n.startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length))))
  }
  /** Tên thư mục session riêng của bot (bot-<bot>~0023<segment>) trong mọi gốc sessions của dataDir. */
  const privateDirs = (botId: string) => {
    const prefix = `bot-${sessionDirName(botId)}~0023`
    return sessionsRoots(dataDir).flatMap((r) => readdirSync(r).filter((n) => n.startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length))))
  }
  /** Bot rời nhóm: ghi `removed_at` như updateGroup (thẳng vào hàng vì nhóm hai bot không gỡ được qua updateGroup). Chưa báo runtime. */
  const removeMember = (thread: string, botId: string) => db.transaction(async (tx) => {
    const gm = schema.groupMember
    await tx.update(gm).set({ removedAt: new Date() }).where(and(eq(gm.groupId, (await groupOfThread(tx, thread))!.id), eq(gm.botId, botId)))
  })
  return {
    seedUser, seedBot, seedWake, wakeUser, steerUser, sendInGroup, sendFromTaintedRun, sendInFullChain, seedHandoff, readSeq,
    eventsOf, runTitle, captureHub, renameBot, holdQueue, untilAsked, cancelRun, runsOf, groupDirs, privateDirs, removeMember,
    clock,
    /**
     * Người bấm "Đổi AI" cho bot: chờ lượt đang chạy của bot báo `run.model_stuck` (tối đa 10 giây) rồi gọi `supervisor.skipModel`, đúng đường API → runtime → bridge.
     * Lời gọi chậm vẫn đang treo lúc gọi, nên không được chờ lượt xong trước bước này.
     */
    switchModel: async (bot: string): Promise<void> => {
      const [b] = await db.select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.name, bot))
      if (!b) throw new Error(`switchModel: không có bot ${bot}`)
      let runId: string | undefined
      const end = Date.now() + 10_000
      while (!runId) {
        const runs = await db.select({ id: schema.run.id }).from(schema.run).where(and(eq(schema.run.botId, b.id), eq(schema.run.status, 'running'))).orderBy(desc(schema.run.createdAt))
        for (const r of runs) if ((await eventsOf(r.id)).some((e) => e.type === 'run.model_stuck')) { runId = r.id; break }
        if (runId) break
        if (Date.now() > end) throw new Error(`switchModel: ${bot} không báo kẹt sau 10 giây`)
        await new Promise((ok) => setTimeout(ok, 50))
      }
      if (!(await rt.supervisor.skipModel(runId))) throw new Error('switchModel: không có lời gọi nào đang chờ token đầu để đổi')
    },
    /** Phát lại lời gọi message_bot thứ nth (từ 1) của bot: gọi lại bot.message với đúng toolCallId, lượt gửi và nội dung của lần đầu. */
    replayCall: async (bot: string, nth: number): Promise<void> => {
      const [b] = await db.select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.name, bot))
      if (!b) throw new Error(`replayCall: không có bot ${bot}`)
      const rows = (await db.select().from(schema.botMessage).where(and(eq(schema.botMessage.fromBotId, b.id), eq(schema.botMessage.kind, 'ask'))).orderBy(schema.botMessage.createdAt))
        .filter((r) => r.fromRunId && r.callId)
      const row = rows[nth - 1]
      if (!row) throw new Error(`replayCall: ${bot} chưa có lời gọi message_bot thứ ${nth} (có ${rows.length})`)
      const [first] = await db.transaction((tx) => asksOfRun(tx, master, row.fromRunId!)).then((a) => a.filter((m) => m.id === row.id))
      const [to] = await db.select({ name: schema.bot.name }).from(schema.bot).where(eq(schema.bot.id, row.toBotId))
      const res = await rt.botMessages.handleCall('space:s1', { type: 'computer.call', callId: `replay${++n}`, botId: b.id, session: groupSession(b.id, threadId), runId: row.fromRunId!, tool: 'bot.message', args: { to: to!.name, text: first!.text, toolCallId: row.callId } } as never)
      if (!(res as { ok: boolean }).ok) throw new Error(`replayCall: ${(res as { text: string }).text}`)
    },
    db, master, rt, mock, threadId, dataDir, statusOf, until,
    /** Một runtime nữa trên cùng DB, như runtime khởi động lại: gọi `close()` của nó khi xong. `sameDir`: dùng lại dataDir của runtime đầu (quét đĩa lúc khởi động). */
    restart: (r: { sameDir?: boolean } = {}) => startRuntime(runtimeOpts(r.sameDir ? dataDir : newDir())),
    priv: (b: string, text: string) => send(b, `th-${b}`, privateSession(b), text),
    grp: (b: string, text: string) => send(b, threadId, groupSession(b, threadId), text),
    done,
    msgs: (thread: string) => db.transaction((tx) => listMessages(tx, master, { threadId: thread, limit: 200 })),
    close: async () => { await rt.close(); await mock.close(); await c.pool.end(); await t.drop(); for (const d of [dataDir, ...extraDirs]) rmSync(d, { recursive: true, force: true }) },
  }
}
