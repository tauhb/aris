import { appendEvent, appendMessage, listComputerEvents, privateSessionKey, readTeachDraft, recordComputerEvent, saveSkill, saveTeachDraft, schema, secretValues, threadForPerson, threadPerson, type ComputerEventKind, type Db } from '@aris/db'
import { and, eq, gte, inArray, min } from 'drizzle-orm'
import type { Projector } from '../projector.ts'
import { asSession, type SessionKey } from '../session-key.ts'
import { freeName, isBuiltinSkill, nameTaken } from '../skills.ts'
import { versionBot } from '../bot-versions.ts'
import { HandError } from './hub.ts'
import type { Leases } from './lease.ts'
import type { ComputerManager } from './manager.ts'
import { DraftError, makeDraft, parseDraft, toMarkdown, type SkillDraft } from './teach-draft.ts'

export const TEACH_MS = 20 * 60_000
export const TEACH_MAX_STEPS = 200
const NOTE_MAX = 1000
const INPUT_MAX = 500

export interface TeachTarget { role: string; name: string; label: string; placeholder: string; text: string; tag: string; selector: string; index: number }
/** Một thao tác aris-hand ghi được (camelCase như RPC teach.drain). */
export interface TeachStep {
  t: number; kind: string; url: string; title: string; target: TeachTarget | null
  value?: string; secret: boolean; key?: string; x?: number; y?: number
}
export type RecordedStep = TeachStep & { note?: string; frameFileId?: string }
export type TeachState = 'recording' | 'drafting' | 'draft' | 'trial' | 'saved' | 'discarded'
interface Drained { steps: TeachStep[] | null; dropped?: number }

interface Live {
  id: string; botId: string; computerId: string; userId: string
  count: number; dropped: number; lastStepSeq: number | null
  timer?: NodeJS.Timeout; busy: Promise<void> | null; stopping: boolean
}

/** Quyền control như takeover: chủ bot, hoặc owner/admin của space chứa bot. */
export async function canControl(db: Db, botId: string, userId: string): Promise<boolean> {
  const [b] = await db.select().from(schema.bot).where(eq(schema.bot.id, botId))
  if (!b) return false
  if (b.ownerId === userId) return true
  const [m] = await db.select().from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, b.spaceId), eq(schema.spaceMember.userId, userId)))
  return m?.role === 'owner' || m?.role === 'admin'
}

/** Bước bí mật không bao giờ mang giá trị, kể cả khi máy gửi nhầm. */
function clean(s: TeachStep): TeachStep {
  const { value, ...rest } = s
  return s.secret || value === undefined ? { ...rest, secret: !!s.secret } : { ...rest, value }
}

/** Các bước của một phiên dạy, kèm ghi chú (gắn vào bước gần nhất trước nó) và ảnh mốc. */
export async function loadSteps(db: Db, master: Buffer, botId: string, sessionId: string): Promise<RecordedStep[]> {
  const [s] = await db.select({ startedAt: schema.teachSession.startedAt }).from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
  if (!s) return []
  const kinds: ComputerEventKind[] = ['teach.step', 'teach.note']
  const [first] = await db.select({ seq: min(schema.computerEvent.seq) }).from(schema.computerEvent)
    .where(and(eq(schema.computerEvent.botId, botId), inArray(schema.computerEvent.kind, kinds), gte(schema.computerEvent.createdAt, s.startedAt)))
  if (first?.seq == null) return []
  const steps: RecordedStep[] = [], bySeq = new Map<number, RecordedStep>(), early: string[] = []
  for (let after = first.seq - 1; ;) {
    const page = await db.transaction((tx) => listComputerEvents(tx, master, { botId, afterSeq: after, kinds, limit: 1000 }))
    for (const e of page) {
      const d = e.data as { sessionId?: string; text?: string; stepSeq?: number | null } & TeachStep
      if (d.sessionId !== sessionId) continue
      if (e.kind === 'teach.step') {
        const { sessionId: _s, ...st } = d
        const r: RecordedStep = { ...clean(st), ...(e.frameFileId ? { frameFileId: e.frameFileId } : {}) }
        steps.push(r); bySeq.set(e.seq, r)
      } else {
        const to = d.stepSeq != null ? bySeq.get(d.stepSeq) : undefined
        if (to) to.note = to.note ? `${to.note}\n${d.text}` : d.text
        else early.push(String(d.text))
      }
    }
    if (page.length < 1000) break
    after = page.at(-1)!.seq
  }
  // Ghi chú trước bước đầu tiên gắn vào bước đầu.
  if (early.length && steps[0]) steps[0].note = [...early, steps[0].note].filter(Boolean).join('\n')
  return steps
}

/**
 * Phiên dạy việc: người cầm máy bằng lease 'teach', runtime rút thao tác từ aris-hand mỗi giây,
 * ghi thành computer_event mã hoá kèm ảnh mốc, rồi giao cho bộ soạn nháp khi dừng.
 */
export class Teach {
  private live = new Map<string, Live>()
  private cards = new Map<string, { messageId: string; card: Record<string, unknown> }>()
  private drafting = new Map<string, Promise<void>>()

  constructor(private o: {
    db: Db; master: Buffer
    manager: Pick<ComputerManager, 'forBot' | 'computerIdOf' | 'isExternal' | 'call'>
    leases: Pick<Leases, 'take' | 'release' | 'active'>
    projector: Pick<Projector, 'postCard' | 'updateCard'>
    saveFrame(botId: string, jpeg: Buffer): Promise<string | null>
    /** Nhịp rút thao tác; 0 là chỉ rút khi gọi drainNow (test). */
    drainMs?: number; leaseMs?: number; maxSteps?: number
    /** Soạn bản nháp sau khi dừng (Task 4). */
    drafter?: (sessionId: string) => Promise<void>
    /** fetch cho lời gọi model khi soạn nháp (test thay bằng model giả). */
    draftFetch?: typeof fetch
    /** Mở lượt chạy của bot (Supervisor.prompt) cho chạy thử. */
    prompt?(p: { botId: SessionKey; runId: string; text: string; mode: 'followup' }): Promise<void>
    /** Báo runner của space làm mới catalog skill. */
    skillsChanged?(spaceId: string, botId: string): void
  }) {}

  /** runId của lượt chạy thử → phiên dạy. */
  private trials = new Map<string, string>()

  private get max() { return this.o.maxSteps ?? TEACH_MAX_STEPS }

  async start(p: { botId: string; userId: string }): Promise<{ sessionId: string }> {
    const { db, manager } = this.o
    if (!(await canControl(db, p.botId, p.userId))) throw new HandError('DENIED', 'cần quyền điều khiển máy của bot để dạy việc')
    const cid = await manager.computerIdOf(p.botId)
    if (cid && (await manager.isExternal(cid))) throw new HandError('BAD_PARAMS', 'máy ngoài không xem trực tiếp được nên không dạy việc được')
    const cur = [...this.live.values()].find((l) => l.botId === p.botId)
    if (cur) {
      if (cur.userId === p.userId) return { sessionId: cur.id }
      throw new HandError('SCREEN_BUSY', 'máy đang được dạy việc')
    }
    // Phiên còn treo ở 'recording' (runtime khởi động lại giữa chừng) không ghi tiếp được.
    await db.update(schema.teachSession).set({ state: 'discarded', endedAt: new Date(), error: 'runtime khởi động lại giữa lúc dạy' })
      .where(and(eq(schema.teachSession.botId, p.botId), eq(schema.teachSession.state, 'recording')))
    const { expiresAt } = await this.o.leases.take(p.botId, p.userId, { kind: 'teach', ms: this.o.leaseMs ?? TEACH_MS })
    let computerId: string
    try {
      computerId = await manager.forBot(p.botId)
      await manager.call(p.botId, 'teach.start', { botId: p.botId }, 30_000)
    } catch (e) {
      await this.o.leases.release(p.botId, p.userId).catch(() => {})
      throw e
    }
    const [b] = await db.select().from(schema.bot).where(eq(schema.bot.id, p.botId))
    // Thẻ dạy nằm ở thread của người dạy.
    const th = await db.transaction((tx) => threadForPerson(tx, { botId: p.botId, userId: p.userId }))
    const session = asSession(privateSessionKey(th, { id: b.id, ownerId: b.ownerId }))
    const [row] = await db.insert(schema.teachSession).values({ orgId: b.orgId, spaceId: b.spaceId, botId: p.botId, computerId, userId: p.userId }).returning()
    await this.record(computerId, p.botId, 'teach.start', { sessionId: row.id, by: p.userId })
    const [u] = await db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, p.userId))
    const card = { kind: 'teach', id: row.id, sessionId: row.id, botId: p.botId, userName: u?.name ?? 'Người dùng', steps: 0, state: 'recording', since: row.startedAt.toISOString(), expiresAt: expiresAt.toISOString() }
    try {
      this.cards.set(row.id, { messageId: await this.o.projector.postCard(session, undefined, card), card })
    } catch (e) { console.error(`thẻ dạy việc ${p.botId}:`, (e as Error).message) }
    const l: Live = { id: row.id, botId: p.botId, computerId, userId: p.userId, count: 0, dropped: 0, lastStepSeq: null, busy: null, stopping: false }
    const ms = this.o.drainMs ?? 1000
    if (ms > 0) {
      l.timer = setInterval(() => { this.drainNow(l.id).catch((e) => console.error(`rút thao tác dạy ${p.botId}:`, (e as Error).message)) }, ms)
      l.timer.unref()
    }
    this.live.set(row.id, l)
    return { sessionId: row.id }
  }

  /** Rút thao tác một lần (vòng 1 s gọi cái này); lời gọi trùng chờ lượt đang chạy. */
  drainNow(sessionId: string): Promise<void> {
    const l = this.live.get(sessionId)
    if (!l || l.stopping) return Promise.resolve()
    l.busy ??= this.drainOnce(l).finally(() => { l.busy = null })
    return l.busy
  }

  private async drainOnce(l: Live) {
    const lease = await this.o.leases.active(l.botId)
    if (lease?.kind !== 'teach' || lease.userId !== l.userId) return this.finish(l, 'hết thời gian dạy')
    const before = l.count
    let r: Drained
    try { r = await this.o.manager.call<Drained>(l.botId, 'teach.drain', { botId: l.botId }, 15_000) } catch (e) {
      // Màn đóng hoặc máy khởi động lại: máy không còn ghi, dừng phiên.
      if (e instanceof HandError && e.code === 'NOT_FOUND') return this.finish(l, 'máy đã ngừng ghi thao tác')
      throw e
    }
    await this.ingest(l, r)
    if (l.count >= this.max) return this.finish(l, `đã đủ ${this.max} bước`)
    if (l.count !== before) await this.updateCard(l.id, { steps: l.count })
  }

  /** Ghi các bước vừa rút; một ảnh mốc sau cả loạt, gắn vào bước cuối. */
  private async ingest(l: Live, r: Drained) {
    const all = r.steps ?? []
    const room = Math.max(0, this.max - l.count)
    const steps = all.slice(0, room)
    l.dropped += (r.dropped ?? 0) + (all.length - steps.length)
    if (!steps.length) return
    let frame: string | null = null
    try {
      const c = await this.o.manager.call<{ jpeg: string; same: boolean }>(l.botId, 'screen.capture', { botId: l.botId }, 15_000)
      if (!c.same) frame = await this.o.saveFrame(l.botId, Buffer.from(c.jpeg, 'base64'))
    } catch { /* thiếu ảnh mốc vẫn ghi bước */ }
    for (const [i, s] of steps.entries()) {
      const { seq } = await this.record(l.computerId, l.botId, 'teach.step', { sessionId: l.id, ...clean(s) }, i === steps.length - 1 ? frame : null)
      l.lastStepSeq = seq
      l.count++
    }
    await this.o.db.update(schema.teachSession).set({ steps: l.count }).where(eq(schema.teachSession.id, l.id))
  }

  async note(p: { sessionId: string; userId: string; text: string }): Promise<void> {
    const l = this.live.get(p.sessionId)
    if (!l || l.userId !== p.userId) throw new HandError('NOT_FOUND', 'không có phiên dạy đang ghi của bạn')
    const text = p.text.trim()
    if (!text || text.length > NOTE_MAX) throw new HandError('BAD_PARAMS', `ghi chú trống hoặc quá ${NOTE_MAX} ký tự`)
    // Rút hết thao tác trước để ghi chú gắn đúng bước vừa làm.
    await this.drainNow(l.id).catch(() => {})
    await this.record(l.computerId, l.botId, 'teach.note', { sessionId: l.id, text, stepSeq: l.lastStepSeq })
  }

  async stop(p: { sessionId: string; userId: string }): Promise<void> {
    const l = this.live.get(p.sessionId)
    if (!l) {
      // Runtime khởi động lại giữa lúc dạy: phiên còn 'recording' nhưng không ghi tiếp được, bỏ phiên và nhả máy.
      const [row] = await this.o.db.select().from(schema.teachSession).where(eq(schema.teachSession.id, p.sessionId))
      if (row?.state !== 'recording' || row.userId !== p.userId) throw new HandError('NOT_FOUND', 'không có phiên dạy đang ghi của bạn')
      await this.o.db.update(schema.teachSession).set({ state: 'discarded', endedAt: new Date(), error: 'runtime khởi động lại giữa lúc dạy' }).where(eq(schema.teachSession.id, row.id))
      await this.o.manager.call(row.botId, 'teach.stop', { botId: row.botId }, 15_000).catch(() => {})
      await this.o.leases.release(row.botId, p.userId).catch(() => {})
      return
    }
    if (l.userId !== p.userId) throw new HandError('NOT_FOUND', 'không có phiên dạy đang ghi của bạn')
    await l.busy?.catch(() => {})
    await this.finish(l, null)
  }

  /** Bỏ phiên: dừng ghi nếu đang ghi, xoá các event teach.* của phiên. */
  async discard(p: { sessionId: string; userId: string }): Promise<void> {
    const l = this.live.get(p.sessionId)
    if (l) {
      if (l.userId !== p.userId) throw new HandError('NOT_FOUND', 'không có phiên dạy đang ghi của bạn')
      await l.busy?.catch(() => {})
      return this.finish(l, null, true)
    }
    const [row] = await this.o.db.select().from(schema.teachSession).where(eq(schema.teachSession.id, p.sessionId))
    if (!row) throw new HandError('NOT_FOUND', 'không có phiên dạy')
    if (row.userId !== p.userId && !(await canControl(this.o.db, row.botId, p.userId))) throw new HandError('DENIED', 'cần quyền điều khiển máy của bot')
    if (row.state === 'saved') throw new HandError('BAD_PARAMS', 'phiên đã lưu thành skill')
    await this.purge(row.id, row.botId)
  }

  async steps(sessionId: string): Promise<RecordedStep[]> {
    const [row] = await this.o.db.select({ botId: schema.teachSession.botId }).from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
    return row ? loadSteps(this.o.db, this.o.master, row.botId, sessionId) : []
  }

  /** Cập nhật thẻ teach trong chat (bộ soạn nháp cũng dùng). */
  async updateCard(sessionId: string, patch: Record<string, unknown>) {
    const c = this.cards.get(sessionId)
    if (!c) return
    c.card = { ...c.card, ...patch }
    try { await this.o.projector.updateCard(c.messageId, c.card) } catch (e) { console.error('thẻ dạy việc:', (e as Error).message) }
  }

  private async finish(l: Live, reason: string | null, discard = false) {
    if (l.stopping) return
    l.stopping = true
    if (l.timer) clearInterval(l.timer)
    this.live.delete(l.id)
    try {
      const r = await this.o.manager.call<Drained>(l.botId, 'teach.stop', { botId: l.botId }, 15_000)
      if (!discard) await this.ingest(l, r)
    } catch (e) { console.error(`dừng ghi dạy ${l.botId}:`, (e as Error).message) }
    await this.o.leases.release(l.botId, l.userId).catch(() => {})
    if (discard) return this.purge(l.id, l.botId)
    await this.record(l.computerId, l.botId, 'teach.stop', { sessionId: l.id, reason, dropped: l.dropped })
    await this.o.db.update(schema.teachSession).set({ state: 'drafting', endedAt: new Date(), steps: l.count }).where(eq(schema.teachSession.id, l.id))
    await this.updateCard(l.id, { steps: l.count, state: 'drafting', ...(reason ? { reason } : {}), ...(l.dropped ? { dropped: l.dropped } : {}) })
    const job = (this.o.drafter ?? ((id: string) => this.draft(id)))(l.id).catch((e) => console.error(`soạn nháp ${l.id}:`, (e as Error).message))
    this.drafting.set(l.id, job.finally(() => this.drafting.delete(l.id)))
  }

  private async purge(sessionId: string, botId: string) {
    const kinds: ComputerEventKind[] = ['teach.start', 'teach.step', 'teach.note', 'teach.stop']
    const ids: string[] = []
    for (let after = 0; ;) {
      const page = await this.o.db.transaction((tx) => listComputerEvents(tx, this.o.master, { botId, afterSeq: after, kinds, limit: 1000 }))
      for (const e of page) if ((e.data as { sessionId?: string }).sessionId === sessionId) ids.push(e.id)
      if (page.length < 1000) break
      after = page.at(-1)!.seq
    }
    if (ids.length) await this.o.db.delete(schema.computerEvent).where(inArray(schema.computerEvent.id, ids))
    await this.o.db.update(schema.teachSession).set({ state: 'discarded', endedAt: new Date(), draft: null }).where(eq(schema.teachSession.id, sessionId))
    await this.updateCard(sessionId, { state: 'discarded' })
  }

  private async record(computerId: string, botId: string, kind: ComputerEventKind, data: unknown, frameFileId?: string | null) {
    return this.o.db.transaction((tx) => recordComputerEvent(tx, this.o.master, { computerId, botId, kind, data, frameFileId }))
  }

  /** Soạn nháp rồi lưu (mã hoá) vào phiên; lỗi thì phiên vẫn sang 'draft' kèm error để người tự sửa. */
  private async draft(sessionId: string) {
    const [row] = await this.o.db.select().from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
    if (row?.state !== 'drafting') return
    try {
      const d = await makeDraft({ db: this.o.db, master: this.o.master, fetch: this.o.draftFetch }, row.botId, sessionId)
      await this.o.db.transaction((tx) => saveTeachDraft(tx, this.o.master, { id: sessionId, draft: d, state: 'draft', error: null }))
      await this.updateCard(sessionId, { state: 'draft', label: 'Bản nháp sẵn sàng', name: d.name, description: d.description })
    } catch (e) {
      const error = (e as Error).message.slice(0, 500)
      await this.o.db.transaction((tx) => saveTeachDraft(tx, this.o.master, { id: sessionId, draft: null, state: 'draft', error }))
      await this.updateCard(sessionId, { state: 'draft', label: 'Chưa soạn được nháp', error })
    }
  }

  /** Chờ bộ soạn nháp của phiên chạy xong (nếu đang chạy). */
  async whenDrafted(sessionId: string) { await this.drafting.get(sessionId) }

  /** Trạng thái, nháp (đã giải mã) và thân Markdown của phiên. */
  async draftOf(sessionId: string): Promise<{ state: TeachState; error: string | null; draft: SkillDraft | null; markdown: string | null } | null> {
    const [row] = await this.o.db.select().from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
    if (!row) return null
    const draft = (await this.o.db.transaction((tx) => readTeachDraft(tx, this.o.master, { id: sessionId }))) as SkillDraft | null
    let markdown: string | null = null
    try { markdown = draft ? toMarkdown(draft) : null } catch { /* nháp quá dài: để người sửa */ }
    return { state: row.state as TeachState, error: row.error, draft, markdown }
  }

  /** Phiên có nháp, người gọi là người dạy hoặc có quyền control. */
  private async ownSession(sessionId: string, userId: string) {
    const [row] = await this.o.db.select().from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
    if (!row) throw new HandError('NOT_FOUND', 'không có phiên dạy')
    if (row.userId !== userId && !(await canControl(this.o.db, row.botId, userId))) throw new HandError('DENIED', 'cần quyền điều khiển máy của bot')
    if (row.state === 'saved') throw new HandError('BAD_PARAMS', 'phiên đã lưu thành skill')
    if (row.state !== 'draft' && row.state !== 'trial') throw new HandError('BAD_PARAMS', 'phiên chưa có bản nháp')
    return row
  }

  /**
   * Chạy thử: mở một lượt chạy của bot trong thread, thân nháp đi kèm làm chỉ dẫn tạm.
   * Nháp không vào catalog skill; chat chỉ hiện câu ngắn.
   */
  async trial(p: { sessionId: string; userId: string; inputs: Record<string, string> }): Promise<{ runId: string }> {
    if (!this.o.prompt) throw new HandError('NOT_FOUND', 'chưa bật chạy thử')
    const row = await this.ownSession(p.sessionId, p.userId)
    const draft = (await this.o.db.transaction((tx) => readTeachDraft(tx, this.o.master, { id: row.id }))) as SkillDraft | null
    if (!draft) throw new HandError('BAD_PARAMS', 'phiên chưa có bản nháp')
    let md: string
    try { md = toMarkdown(draft) } catch (e) { throw new HandError('BAD_PARAMS', (e as Error).message) }
    const vals = draft.inputs.map((x) => ({ ...x, value: String(p.inputs?.[x.key] ?? '').trim() }))
    const missing = vals.filter((x) => !x.value).map((x) => x.label)
    if (missing.length) throw new HandError('BAD_PARAMS', `thiếu đầu vào: ${missing.join(', ')}`)
    if (vals.some((x) => x.value.length > INPUT_MAX)) throw new HandError('BAD_PARAMS', `đầu vào quá ${INPUT_MAX} ký tự`)
    const visible = `Chạy thử skill nháp ${draft.name}${vals.length ? ` với đầu vào: ${vals.map((x) => `${x.label} = ${x.value}`).join(', ')}` : ''}`
    const guide = [
      visible, '',
      'Chỉ dẫn tạm cho lượt chạy thử này (bản nháp skill, chưa lưu). Làm theo các bước, thay {{khoá}} bằng giá trị đầu vào:',
      ...vals.map((x) => `- {{${x.key}}} = ${x.value}`),
      `<skill_nhap name="${draft.name}">`, md, '</skill_nhap>',
      'Xong thì báo kết quả theo mục Đầu ra; bước nào không làm được thì nói rõ.',
    ].join('\n')
    const { id: runId, session } = await this.o.db.transaction(async (tx) => {
      const [b] = await tx.select({ id: schema.bot.id, ownerId: schema.bot.ownerId }).from(schema.bot).where(eq(schema.bot.id, row.botId))
      if (!b) throw new HandError('NOT_FOUND', 'không có bot')
      const th = await threadForPerson(tx, { botId: row.botId, userId: p.userId })
      // Màn hình máy là của bot: lượt đang chạy ở thread riêng của bất kỳ ai cũng làm máy bận.
      const [busy] = await tx.select({ id: schema.run.id }).from(schema.run).innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId))
        .where(and(eq(schema.thread.botId, row.botId), inArray(schema.thread.kind, ['bot', 'work']), inArray(schema.run.status, ['queued', 'running']))).limit(1)
      if (busy) throw new HandError('SCREEN_BUSY', 'bot đang chạy một lượt khác; chờ xong rồi chạy thử')
      const [run] = await tx.insert(schema.run).values({ orgId: th.orgId, spaceId: th.spaceId, threadId: th.id, botId: row.botId, userId: threadPerson(th, b.ownerId) }).returning()
      const msg = await appendMessage(tx, this.o.master, { threadId: th.id, role: 'user', blocks: [{ type: 'text', text: visible }], runId: run.id, authorId: p.userId })
      await appendEvent(tx, this.o.master, { threadId: th.id, runId: run.id, event: { type: 'thread.message.created', message: msg } })
      await tx.update(schema.teachSession).set({ state: 'trial', trialRunId: run.id }).where(eq(schema.teachSession.id, row.id))
      return { id: run.id, session: asSession(privateSessionKey(th, b)) }
    })
    this.trials.set(runId, row.id)
    await this.updateCard(row.id, { state: 'trial', label: 'Đang chạy thử', trialRunId: runId, trialStatus: 'running' })
    await this.o.prompt({ botId: session, runId, text: guide, mode: 'followup' })
    // Supervisor có thể đã đánh lỗi lượt ngay (runner không lên).
    await this.observeRun(runId)
    return { runId }
  }

  /** Gọi khi một lượt có thể vừa kết thúc: lượt chạy thử xong thì cập nhật thẻ teach. */
  async observeRun(runId: string): Promise<void> {
    const sessionId = this.trials.get(runId)
    if (!sessionId) return
    const [r] = await this.o.db.select({ status: schema.run.status }).from(schema.run).where(eq(schema.run.id, runId))
    // `parked`: lượt chạy thử đỗ chờ người duyệt, chưa xong.
    if (!r || r.status === 'queued' || r.status === 'running' || r.status === 'parked') return
    this.trials.delete(runId)
    const ok = r.status === 'completed'
    await this.updateCard(sessionId, { label: ok ? 'Chạy thử xong' : 'Chạy thử lỗi', trialRunId: runId, trialStatus: r.status })
  }

  /** Lưu nháp (người dùng có thể đã sửa) thành skill của người dạy, gán cho bot của phiên. */
  async save(p: { sessionId: string; userId: string; draft: unknown }): Promise<{ skillId: string; name: string }> {
    const row = await this.ownSession(p.sessionId, p.userId)
    const steps = await loadSteps(this.o.db, this.o.master, row.botId, row.id)
    const values = await this.o.db.transaction((tx) => secretValues(tx, this.o.master, { spaceId: row.spaceId }))
    let d: SkillDraft, body: string
    try {
      d = parseDraft(p.draft, { steps, secretValues: values })
      body = toMarkdown(d)
    } catch (e) {
      if (e instanceof DraftError) throw new HandError('BAD_PARAMS', e.message)
      throw e
    }
    const other = isBuiltinSkill(d.name) ? `${d.name}-2` : await freeName(this.o.db, row.userId, d.name)
    if (other) throw nameTaken(d.name, other)
    let skillId: string
    try {
      skillId = await this.o.db.transaction(async (tx) => {
        const { id } = await saveSkill(tx, this.o.master, { spaceId: row.spaceId, ownerUserId: row.userId, name: d.name, description: d.description, body, source: 'taught', teachSessionId: row.id })
        await tx.insert(schema.skillBot).values({ skillId: id, botId: row.botId, orgId: row.orgId }).onConflictDoNothing()
        await saveTeachDraft(tx, this.o.master, { id: row.id, draft: d, state: 'saved', error: null })
        await tx.update(schema.teachSession).set({ skillId: id }).where(eq(schema.teachSession.id, row.id))
        return id
      })
    } catch (e) {
      // Hai lần lưu cùng lúc trùng tên: chỉ mục unique chặn.
      if ((e as { code?: string; cause?: { code?: string } }).code === '23505' || (e as { cause?: { code?: string } }).cause?.code === '23505') throw nameTaken(d.name, `${d.name}-2`)
      throw e
    }
    this.o.skillsChanged?.(row.spaceId, row.botId)
    await versionBot(this.o, { botId: row.botId, by: `user:${row.userId}`, source: 'panel' })
    await this.updateCard(row.id, { state: 'saved', label: 'Đã lưu skill', name: d.name, description: d.description, skillId })
    return { skillId, name: d.name }
  }

  stopAll() {
    for (const l of this.live.values()) if (l.timer) clearInterval(l.timer)
  }
}
