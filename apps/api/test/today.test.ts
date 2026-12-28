// NC21a Task 9: API Hôm nay và cài đặt trợ lý chủ động.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { and, eq, inArray } from 'drizzle-orm'
import { appendMessage, ensureBotThread, readMessage, schema, updateMessageBlocks, upsertOpenWork } from '@aris/db'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, m: ReturnType<typeof rpcClient>
let orgId: string, aId: string, mId: string, spaceId: string, botId: string, threadId: string
let lateMsg: string, waitMsg: string
const sys = () => api.deps.systemDb
const master = () => api.deps.env.masterKey
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

/** Như runtime: thẻ luôn đăng ở trạng thái chờ rồi mới có kết quả. */
const botCard = (card: Record<string, unknown>) => sys().transaction(async (tx) => {
  const { id } = await appendMessage(tx, master(), { threadId, role: 'bot', blocks: [{ type: 'card', card: { ...card, state: 'waiting' } }] })
  if (card.state !== 'waiting') await updateMessageBlocks(tx, master(), { messageId: id, blocks: [{ type: 'card', card }] })
  return id
})
const suggest = async (o: { userId: string; title: string; messageId: string; key: string }) => {
  const [r] = await sys().insert(schema.assistantSuggestion).values({
    orgId, spaceId, userId: o.userId, botId, title: o.title, draft: `Làm giúp: ${o.title}`, night: day(0), dedupeKey: o.key,
    evidence: [{ kind: 'message', sourceId: o.messageId, quote: 'Gửi báo giá cho ai?' }],
  }).returning({ id: schema.assistantSuggestion.id })
  return r!.id
}

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); orgId = me.org.id; aId = me.user.id
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  await seedCredential(api, { id: 'cred-1', orgId, ownerId: aId, models: ['m-1'] })
  botId = (await a.bots.create({ spaceId, name: 'Tín' })).id
  await a.bots.update({ id: botId, patch: { modelProvider: 'cred-1', modelId: 'm-1' } })
  await a.members.invite({ email: 'm@anphat.vn', role: 'member' })
  m = rpcClient(api, await api.signUp('m@anphat.vn', 'Lan'))
  mId = (await m.me.get()).user.id
  threadId = (await sys().transaction((tx) => ensureBotThread(tx, { botId, userId: aId }))).id
  lateMsg = await botCard({ kind: 'ask', id: 'c-late', botId, state: 'timeout', question: 'Gửi báo giá cho ai?', since: new Date(Date.now() - 3_600_000).toISOString() })
  await sys().insert(schema.orgPolicy).values({ orgId, proactiveEnabled: true }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { proactiveEnabled: true } })
  await sys().insert(schema.dailyReport).values({
    orgId, userId: aId, day: day(-1),
    body: { runs: [], routines: { runs: 0, failed: 0, failedList: [] }, cost: { usd: 0, limitUsd: null, share: null }, waiting: { cards: 0, suggestions: 0, staleWork: 0 } },
  })
})
afterAll(async () => { await api?.close() })

const suggState = async (id: string) => (await sys().select().from(schema.assistantSuggestion).where(eq(schema.assistantSuggestion.id, id)))[0]!.state

describe('today RPC', () => {
  let s1: string, s2: string

  it('overview: chỉ đề xuất của mình, thẻ đã thôi chờ, báo cáo hôm qua, badge', async () => {
    s1 = await suggest({ userId: aId, title: 'Gửi báo giá', messageId: lateMsg, key: 'k1' })
    await suggest({ userId: mId, title: 'Việc của Lan', messageId: lateMsg, key: 'k2' })
    const o = await a.today.overview()
    expect(o).toMatchObject({ enabled: true, mine: true, isAdmin: true })
    expect(o.suggestions).toHaveLength(1)
    expect(o.suggestions[0]).toMatchObject({ id: s1, botName: 'Tín', title: 'Gửi báo giá' })
    expect(o.suggestions[0]!.evidence[0]).toMatchObject({ label: 'Tin nhắn', link: `/app/${botId}` })
    expect(o.cards).toHaveLength(1)
    expect(o.cards[0]).toMatchObject({ late: true, botName: 'Tín', messageId: lateMsg })
    expect(o.report?.day).toBe(day(-1))
    // Thẻ đang chờ chỉ đếm ở "Chờ bạn".
    expect(o.badge).toBe(o.suggestions.length)
  })

  it('đề xuất mất nguồn thì hết hạn và bị bỏ khỏi danh sách', async () => {
    const gone = await suggest({ userId: aId, title: 'Mất nguồn', messageId: 'khong-co', key: 'k-gone' })
    const o = await a.today.overview()
    expect(o.suggestions.map((s) => s.id)).toEqual([s1])
    expect(await suggState(gone)).toBe('expired')
  })

  it('accept trả bản nháp, gọi lại vẫn vậy', async () => {
    const first = await a.today.accept({ id: s1 })
    expect(first).toEqual({ botId, draft: 'Làm giúp: Gửi báo giá' })
    expect(await a.today.accept({ id: s1 })).toEqual(first)
    expect(await suggState(s1)).toBe('accepted')
    expect((await a.today.overview()).suggestions).toEqual([])
  })

  it('dismiss ghi lý do; chữ tự do quá 200 ký tự bị chặn', async () => {
    s2 = await suggest({ userId: aId, title: 'Việc thứ hai', messageId: lateMsg, key: 'k3' })
    await expect(a.today.dismiss({ id: s2, reason: 'x'.repeat(201) })).rejects.toThrow()
    expect(await suggState(s2)).toBe('open')
    await a.today.dismiss({ id: s2, reason: 'wrong' })
    expect(await suggState(s2)).toBe('dismissed')
    await expect(a.today.dismiss({ id: s2, reason: 'wrong' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('answerExpired gửi một lượt, lần hai NOT_FOUND, thẻ waiting bị từ chối', async () => {
    await a.today.answerExpired({ messageId: lateMsg, cardId: 'c-late', answer: 'Anh Hùng' })
    const prompts = runtimeCalls(api).filter(([n]) => n === 'prompt')
    expect(prompts).toHaveLength(1)
    const text = JSON.stringify(prompts[0]![1])
    expect(text).toContain('Trả lời câu hỏi lúc')
    expect(text).toMatch(/\d{2}:\d{2} \d{2}\/\d{2}/)
    expect(text).toContain('Gửi báo giá cho ai?')
    expect(text).toContain('Anh Hùng')
    await expect(a.today.answerExpired({ messageId: lateMsg, cardId: 'c-late', answer: 'Anh Hùng' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(runtimeCalls(api).filter(([n]) => n === 'prompt')).toHaveLength(1)
    const threadMsgs = await sys().select().from(schema.message).where(and(eq(schema.message.threadId, threadId), eq(schema.message.role, 'user')))
    expect(threadMsgs).toHaveLength(1)
    // Thẻ đã có lateAnsweredAt nên không còn trong danh sách.
    expect((await a.today.overview()).cards.filter((c) => c.messageId === lateMsg)).toEqual([])
    waitMsg = await botCard({ kind: 'ask', id: 'c-wait', botId, state: 'waiting', question: 'Còn chờ?' })
    await expect(a.today.answerExpired({ messageId: waitMsg, cardId: 'c-wait', answer: 'ok' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    // Thẻ có lateAnsweredAt được ghi vào tin.
    const stored = await sys().transaction((tx) => readMessage(tx, master(), lateMsg))
    expect(stored?.blocks[0]).toMatchObject({ type: 'card', card: { id: 'c-late', state: 'timeout', lateAnsweredAt: expect.any(String) } })
  })

  it('gửi lỗi thì thẻ trở lại danh sách, không mất câu hỏi', async () => {
    const failMsg = await botCard({ kind: 'ask', id: 'c-fail', botId, state: 'timeout', question: 'Hỏi lỗi?', since: new Date(Date.now() - 7_200_000).toISOString() })
    const rt = api.deps.runtime, real = rt.prompt
    rt.prompt = async () => { throw new Error('runtime hỏng') }
    try {
      await expect(a.today.answerExpired({ messageId: failMsg, cardId: 'c-fail', answer: 'Có' })).rejects.toThrow()
    } finally { rt.prompt = real }
    const card = (await a.today.overview()).cards.find((c) => c.messageId === failMsg)
    expect(card).toMatchObject({ late: true })
    expect(card!.card).not.toHaveProperty('lateAnsweredAt')
  })

  it('openWork: chỉ việc dở của mình, giải mã tên, đánh dấu stale', async () => {
    const put = (userId: string | null, title: string) => sys().transaction((tx) => upsertOpenWork(tx, master(), { spaceId, botId, userId: userId!, title }))
    const mine = await put(aId, 'Chốt bảng lương'), old = await put(aId, 'Việc cũ'), theirs = await put(mId, 'Việc của Lan')
    await put(null, 'Việc trước NC21')
    await sys().update(schema.openWork).set({ updatedAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(schema.openWork.id, old.id))
    const w = (await a.today.overview()).openWork
    expect(w.map((x) => x.id).sort()).toEqual([mine.id, old.id].sort())
    expect(w.find((x) => x.id === mine.id)).toMatchObject({ title: 'Chốt bảng lương', botName: 'Tín', stale: false })
    expect(w.find((x) => x.id === old.id)).toMatchObject({ title: 'Việc cũ', stale: true })
    expect(w.map((x) => x.id)).not.toContain(theirs.id)
  })

  it('openWork: owed chỉ đúng khi đã báo người, kèm hạn', async () => {
    const due = new Date('2026-12-02T02:00:00Z')
    const put = (title: string) => sys().transaction((tx) => upsertOpenWork(tx, master(), { spaceId, botId, userId: aId, title, due }))
    const late = await put('Hẹn đã báo'), waiting = await put('Hẹn chưa báo')
    await sys().update(schema.openWork).set({ notifiedAt: new Date() }).where(eq(schema.openWork.id, late.id))
    const w = (await a.today.overview()).openWork
    expect(w.find((x) => x.id === late.id)).toMatchObject({ owed: true, dueAt: due.toISOString() })
    expect(w.find((x) => x.id === waiting.id)).toMatchObject({ owed: false, dueAt: due.toISOString() })
    expect((await m.today.overview()).openWork.map((x) => x.id)).not.toContain(late.id)
    await sys().delete(schema.openWork).where(inArray(schema.openWork.id, [late.id, waiting.id]))
  })

  it('người thứ hai không thấy và không đụng được đề xuất của người kia', async () => {
    const o = await m.today.overview()
    expect(o.isAdmin).toBe(false)
    expect(o.suggestions.map((s) => s.id)).not.toContain(s1)
    await expect(m.today.accept({ id: s1 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(m.today.dismiss({ id: s1, reason: 'wrong' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await suggState(s1)).toBe('accepted')
    // Người thứ hai không trả lời muộn hộ được thẻ của người kia (thread riêng của A).
    await expect(m.today.answerExpired({ messageId: lateMsg, cardId: 'c-late', answer: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('prefs: tắt rồi đọc lại', async () => {
    expect(await a.today.prefs.get()).toEqual({ enabled: true })
    await a.today.prefs.set({ enabled: false })
    expect(await a.today.prefs.get()).toEqual({ enabled: false })
    expect((await a.today.overview()).mine).toBe(false)
    await a.today.prefs.set({ enabled: true })
    expect(await a.today.prefs.get()).toEqual({ enabled: true })
  })
})

describe('bot đã lưu trữ và today.badge', () => {
  it('đề xuất, thẻ chờ, việc dở của bot đã lưu trữ không hiện; đề xuất open chuyển expired; badge nhẹ khớp', async () => {
    const old = (await a.bots.create({ spaceId, name: 'Cũ' })).id
    const oldThread = (await sys().transaction((tx) => ensureBotThread(tx, { botId: old, userId: aId }))).id
    const msg = (await sys().transaction((tx) => appendMessage(tx, master(), { threadId: oldThread, role: 'bot', blocks: [{ type: 'text', text: 'Báo giá cho ai?' }] }))).id
    // Thẻ chờ phải gắn lượt chạy thật: botsWaiting (badge nhẹ) chỉ đếm tin bot có runId.
    const runId = `run-old-${Date.now()}`
    await sys().insert(schema.run).values({ id: runId, orgId, spaceId, threadId: oldThread, botId: old, status: 'waiting' })
    await sys().transaction((tx) => appendMessage(tx, master(), { threadId: oldThread, role: 'bot', runId, blocks: [{ type: 'card', card: { kind: 'ask', id: 'c-old', botId: old, state: 'waiting', question: 'Chờ?' } }] }))
    await sys().transaction((tx) => upsertOpenWork(tx, master(), { spaceId, botId: old, userId: aId, title: 'Việc của bot cũ' }))
    const [sg] = await sys().insert(schema.assistantSuggestion).values({
      orgId, spaceId, userId: aId, botId: old, title: 'Đề xuất của bot cũ', draft: 'x', night: day(0), dedupeKey: 'k-old',
      evidence: [{ kind: 'message', sourceId: msg, quote: 'Báo giá cho ai?' }],
    }).returning({ id: schema.assistantSuggestion.id })
    const before = await a.today.overview()
    expect(before.suggestions.map((x) => x.botId)).toContain(old)
    expect(before.cards.map((x) => x.botId)).toContain(old)
    expect(before.openWork.map((x) => x.botId)).toContain(old)
    const countBefore = (await a.today.badge()).count
    await a.bots.archive({ id: old })
    const o = await a.today.overview()
    expect(o.suggestions.map((x) => x.botId)).not.toContain(old)
    expect(o.cards.map((x) => x.botId)).not.toContain(old)
    expect(o.openWork.map((x) => x.botId)).not.toContain(old)
    expect(await suggState(sg!.id)).toBe('expired')
    // Huy hiệu nhẹ bỏ đề xuất của bot đã lưu trữ (đã expired ở overview); thẻ chờ vốn không tính ở đây.
    expect((await a.today.badge()).count).toBe(countBefore - 1)
  })

  it('today.badge: không ghi DB, chỉ đếm đề xuất open của mình và bot còn sống', async () => {
    const id = await suggest({ userId: aId, title: 'Mở để đếm', messageId: 'khong-co-nguon', key: 'k-badge' })
    const n = (await a.today.badge()).count
    // Nguồn không còn nhưng badge nhẹ không kiểm nguồn nên không đụng state.
    expect(await suggState(id)).toBe('open')
    expect((await m.today.badge()).count).toBeLessThan(n)
    await sys().update(schema.assistantSuggestion).set({ state: 'dismissed' }).where(eq(schema.assistantSuggestion.id, id))
    expect((await a.today.badge()).count).toBe(n - 1)
  })

  it('overview: báo cáo ngày hỏng dạng thì report null, trang vẫn tải', async () => {
    const d = day(-3)
    await sys().insert(schema.dailyReport).values({ orgId, userId: aId, day: d, body: { hỏng: true } })
    try {
      await sys().delete(schema.dailyReport).where(and(eq(schema.dailyReport.userId, aId), eq(schema.dailyReport.day, day(-1))))
      expect((await a.today.overview()).report).toBeNull()
    } finally {
      await sys().delete(schema.dailyReport).where(and(eq(schema.dailyReport.userId, aId), eq(schema.dailyReport.day, d)))
    }
  })
})

describe('admin.proactive', () => {
  it('get trả công tắc, model và số thành viên', async () => {
    const g = await a.admin.proactive.get()
    expect(g).toMatchObject({ enabled: true, verifierModel: null, members: 2, digestHour: 8 })
    expect(g.models.map((x) => x.ref)).toContain('cred-1/m-1')
  })
  it('helperUsable: model phụ chưa chọn thì false (job đêm sẽ failed), chọn model của công ty thì true, model lạ thì false', async () => {
    expect((await a.admin.proactive.get())).toMatchObject({ helperModel: null, helperUsable: false })
    const up = (helperModel: string | null) => sys().update(schema.orgPolicy).set({ helperModel }).where(eq(schema.orgPolicy.orgId, orgId))
    try {
      await up('cred-1/m-1')
      expect(await a.admin.proactive.get()).toMatchObject({ helperModel: 'cred-1/m-1', helperUsable: true })
      await up('khac/model')
      expect(await a.admin.proactive.get()).toMatchObject({ helperUsable: false })
    } finally { await up(null) }
  })
  it('set ghi org_policy và nhật ký; model ngoài danh sách bị chặn; thành viên bị FORBIDDEN', async () => {
    await a.admin.proactive.set({ enabled: false, verifierModel: 'cred-1/m-1' })
    const [p] = await sys().select().from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, orgId))
    expect(p).toMatchObject({ proactiveEnabled: false, proactiveVerifierModel: 'cred-1/m-1' })
    const log = await sys().select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.action, 'org.proactive')))
    expect(log).toHaveLength(1)
    expect(log[0]!.detail).toEqual({ enabled: false, verifierModel: 'cred-1/m-1' })
    await expect(a.admin.proactive.set({ enabled: true, verifierModel: 'khac/model' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(m.admin.proactive.set({ enabled: true, verifierModel: null })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(m.admin.proactive.get()).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await a.admin.proactive.set({ enabled: true, verifierModel: null })
    expect((await a.admin.proactive.get())).toMatchObject({ enabled: true, verifierModel: null })
  })
})
