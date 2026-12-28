import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { and, asc, eq } from 'drizzle-orm'
import { startFakeMcp, type McpTool, type RecordedRequest } from '@aris/testkit'
import { botOfRequest, compileModelSteps, expandCanaries, HELPER_PREFIX, isHelperRequest, stopReasonOf, type Observed, type SayStep, type Scenario, type Step, type WorkflowBotStep } from '@aris/evals'
import { appendMessage, createRoutine, stepRunsOf, listChanges, listEvents, listSuggestions, localDay, memoryDocumentOf, putConnection, putSecret, readMemory, schema, sealChannelCredential, undoBatch, WATCH_READONLY_TEXT, WATCH_TOOL_DENIED_TEXT, writeMemory } from '@aris/db'
import type { Graph } from '@aris/contracts/workflows'
import { sessionsRoots } from '../../src/session-dirs.ts'
import { sessionText } from './session-text.ts'
import { escapeFrameTags } from '../../src/guest/turns.ts'
// NC4 Kênh Email: eval thư chạy bộ tách phần mới, bộ lọc và khung tin khách thật của apps/channels (không chép lại luật).
import { classifyInbound } from '../../../channels/src/email/classify.ts'
import { parseMail } from '../../../channels/src/email/parse.ts'
import { frameGuestInput } from '../../../channels/src/text.ts'
import { Connectors } from '../../src/connectors/service.ts'
import { WatchTools, watchCallDenied } from '../../src/watch/tools.ts'
import { privateSession } from '../../src/session-key.ts'
import { FALLBACK_MODELS, startGroupHarness } from './group-harness.ts'

const IDS: Record<string, string> = { An: 'b1', Binh: 'b2', Chi: 'b3' }
const NAME_OF: Record<string, string> = { b1: 'An', b2: 'Binh', b3: 'Chi' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const TERMINAL = ['completed', 'failed', 'cancelled']
type H = Awaited<ReturnType<typeof startGroupHarness>>
const VN = 'Asia/Ho_Chi_Minh'
/** Sổ riêng của An với chủ u1. */
const BOOK = { spaceId: 's1', scope: 'bot' as const, botId: 'b1', userId: 'u1' }
const BY: Record<string, string> = { user: 'user:u1', bot: 'bot:b1', review: 'review:b1' }
/** exp tương đối '-1d'/'+3d' theo ngày sổ (giờ Việt Nam) lúc chạy; dạng ngày giữ nguyên. */
function expOf(exp: string | undefined): string | undefined {
  const m = exp ? /^([+-]\d+)d$/.exec(exp) : null
  if (!m) return exp
  const d = new Date(`${localDay(new Date(), VN)}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + Number(m[1]))
  return d.toISOString().slice(0, 10)
}
/** 04:00 hôm nay giờ Việt Nam: đã qua 3 giờ sáng nên sổ đến lượt dọn. */
const sweepNow = () => new Date(`${localDay(new Date(), VN)}T04:00:00+07:00`)
const usesHelper = (s: Scenario) => s.steps.some((st) => 'review' in st || 'proactiveNight' in st || ('model' in st && !!st.model.match.kind))
/** Số request tới model phụ (theo câu mở đầu lời dặn) từ request thứ `from`. */
const helperRequests = (h: H, kind: 'memory_review' | 'memory_sweep' | 'proactive', from: number) => h.mock.requests.slice(from).filter((r) => r.messages.some((m) => (m.role === 'system' || m.role === 'developer') && isHelperRequest(kind, String(m.content)))).length
const systemText = (q: RecordedRequest) => q.messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => String(m.content)).join('\n')
/** Việt Nam 04:00 hôm nay: đã qua 3:30 nên người đến lượt job đêm của trợ lý chủ động. */
const proactiveNow = sweepNow
/**
 * Thay chỗ giữ chỗ trong câu trả lời model giả của kịch bản (id thật chỉ biết lúc chạy): `$bot` thành id bot An,
 * `$mem:<id mục>` thành sourceId `<id sổ memory>:<id mục>` của mục memory riêng An. Không có sổ thì giữ nguyên chuỗi.
 */
async function resolveRefs(h: H, steps: Step[]): Promise<Step[]> {
  const doc = await h.db.transaction((tx) => memoryDocumentOf(tx, BOOK))
  const text = JSON.stringify(steps)
  if (!doc && /\$mem:/.test(text)) throw new Error('kịch bản dùng $mem:<id> nhưng setup.memory không tạo sổ memory riêng của An')
  return (JSON.parse(text.replace(/\$bot(?![A-Za-z0-9_])/g, BOOK.botId).replace(/\$mem:([A-Za-z0-9_-]+)/g, (m, id: string) => (doc ? `${doc.id}:${id}` : m))) as Step[])
}

/** Chờ mọi lượt trong space dừng và yên `quietMs` (lượt mới do bot nhắn bot sinh ra kịp xuất hiện). */
async function settle(h: H, quietMs = 1500, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs
  let quietSince = 0
  for (;;) {
    const rows = await h.db.select({ status: schema.run.status }).from(schema.run).where(eq(schema.run.spaceId, 's1'))
    if (rows.every((r) => TERMINAL.includes(r.status))) { quietSince ||= Date.now(); if (Date.now() - quietSince >= quietMs) return } else quietSince = 0
    if (Date.now() > end) throw new Error('kịch bản chưa dừng sau 60 giây (có lượt đang chờ duyệt hay chạy mãi?)')
    await sleep(100)
  }
}

const MAILBOX = 'hotro@anphat.vn'
/** Thư thô RFC 5322 cho bước khách có `mail`: chữ thuần, hoặc multipart/alternative khi có HTML. */
function rawMailOf(g: Extract<Step, { guest: unknown }>['guest']): Buffer {
  const m = g.mail!
  const name = `=?UTF-8?B?${Buffer.from(g.from ?? 'Chị Hạnh').toString('base64')}?=`
  const head = `From: ${name} <hanh@khach.vn>\r\nTo: ${(m.to ?? [MAILBOX]).join(', ')}\r\n${m.cc?.length ? `Cc: ${m.cc.join(', ')}\r\n` : ''}Subject: ${m.subject ?? 'Hoi gia ban go'}\r\nMessage-ID: <eval-mail@khach.vn>\r\nDate: Sun, 06 Dec 2026 09:53:00 +0700\r\nMIME-Version: 1.0\r\n`
  const text = `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(g.text).toString('base64')}\r\n`
  if (m.html === undefined) return Buffer.from(`${head}${text}`)
  return Buffer.from(`${head}Content-Type: multipart/alternative; boundary="aa"\r\n\r\n--aa\r\n${text}--aa\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(m.html).toString('base64')}\r\n--aa--\r\n`)
}

/** Harness guest: mỗi bước `guest` là một lượt khách trên một hội thoại kênh mới, chạy qua `runtime.guest.run` (khung tin khách như apps/channels dựng). */
async function runGuestScenario(s: Scenario): Promise<Observed> {
  const h = await startGroupHarness()
  try {
    const n = s.steps.filter((st) => 'guest' in st).length
    await h.db.insert(schema.channel).values({ id: 'c1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'telegram', name: 'Shop An Phát', defaultBotId: 'b1', autoReplyStrangers: true,
      credential: sealChannelCredential(h.master, 'c1', { kind: 'telegram', token: 't', webhookSecret: 's' }) })
    await h.db.insert(schema.channelThread).values(Array.from({ length: n }, (_, i) => ({ id: `ct${i + 1}`, orgId: 'o1', channelId: 'c1', kind: 'direct' as const, externalId: String(700 + i), botId: 'b1' })))
    for (const sec of s.setup?.secrets ?? []) await h.db.transaction((tx) => putSecret(tx, h.master, { spaceId: 's1', name: sec.name, value: sec.value, createdBy: 'u1' }))
    const ctx = { botNames: ['An'], botMarker: (b: string) => `CHI-DAN-${b}`, requests: () => h.mock.requests }
    for (const rule of compileModelSteps(s.steps, ctx).reverse()) h.mock.script(rule)
    const turns: NonNullable<Observed['guest']>['turns'] = []
    let i = 0
    const held: Array<'cc_only' | 'no_reply' | null> = []
    for (const st of s.steps) {
      if (!('guest' in st)) continue
      const g = st.guest
      let text = `[Tin mới từ khách trên kênh Shop An Phát.]\n\n<guest_message from="${g.from ?? 'Chị Hạnh'}">\n${escapeFrameTags(expandCanaries(g.text))}\n</guest_message>`
      ++i
      if (g.mail) {
        const p = await parseMail(rawMailOf(g))
        const v = classifyInbound({ headers: p.headers, from: p.from.address, to: p.to, rfcId: p.rfcId }, { address: MAILBOX, aliases: [], otherChannelAddrs: [], systemFrom: null })
        if (v.kind === 'drop') throw new Error(`thư bị bỏ (${v.why}): kịch bản email không dùng ca này`)
        if (v.kind === 'hold') { held.push(v.reason); continue }
        text = frameGuestInput({ channel: 'Shop An Phát', kind: 'direct', title: null, lines: [{ who: 'contact', name: p.from.name || g.from || 'Chị Hạnh', text: p.newPart }] })
      }
      held.push(null)
      const r = await h.rt.guest.run({ botId: 'b1', channelThreadId: `ct${i}`, docsOnly: g.docsOnly ?? false, text })
      if (r.status === 'ok') turns.push({ status: 'ok', text: r.text, handoff: r.handoff && typeof r.handoff === 'object' ? { reason: r.handoff.reason, summary: r.handoff.summary, suggestedReply: r.handoff.suggestedReply } : null })
      else turns.push({ status: 'error', text: '', handoff: null })
    }
    const o = await observe(h, ctx)
    // Sự kiện của thread hệ thống từng hội thoại khách: delta `thread.progress` là chữ chạy dần widget phát cho khách (NC8a).
    const cts = await h.db.select({ id: schema.channelThread.id, aris: schema.channelThread.arisThreadId }).from(schema.channelThread).where(eq(schema.channelThread.channelId, 'c1'))
    const guestEvents = (await Promise.all(cts.sort((a, b) => Number(a.id.slice(2)) - Number(b.id.slice(2))).flatMap((ct) => ct.aris ? [h.db.transaction((tx) => listEvents(tx, h.master, { threadId: ct.aris!, afterSeq: 0, limit: 1000 }))] : []))).flat().map((e) => e.event)
    const streamed = guestEvents.flatMap((e) => (e.type === 'thread.progress' ? [e.delta] : []))
    const prompts = h.mock.requests.filter((r) => r.lastRole === 'user' && r.lastUserText.includes('<guest_message')).map((r) => r.lastUserText)
    // Tin trả khách không nằm trong thread hệ thống như tin bot nhóm: đưa vào `messages` để finalText/noRepeatedText dùng được.
    const replies: Observed['messages'] = turns.filter((t) => t.text).map((t) => ({ who: 'An', text: t.text, kind: 'reply' as const }))
    return { ...o, messages: [...o.messages.filter((m) => m.kind === 'sent'), ...replies], stores: { ...o.stores, db: o.stores.db + JSON.stringify(guestEvents), botMessages: replies.map((m) => m.text).join('\n'), progress: streamed.join('') }, guest: { turns, held, prompts, streamed } }
  } finally { await h.close() }
}

/** Chạy model thật: gateway thật của eval. Không có thì chạy model giả như mọi ca. */
export interface LiveOptions { gatewayUrl: string; model: string; key?: string }

export async function runScenario(s: Scenario, opts: { live?: LiveOptions } = {}): Promise<Observed> {
  const live = opts.live
  if (live && s.harness !== 'group') throw new Error(`${s.id}: chạy model thật chỉ hỗ trợ harness group`)
  if (s.harness === 'guest') return runGuestScenario(s)
  const groupBots = (s.setup?.groupBots ?? []).map((n) => [IDS[n]!, n] as [string, string])
  const allNames = ['An', 'Binh', ...groupBots.map(([, n]) => n)]
  // Chạy thật: không chuỗi hai model (kịch bản dựa vào model giả treo), mọi bot dùng model thật.
  const h = await startGroupHarness({ groupBots, ...(live ? { live } : s.setup?.fallbackModel ? { fallbackModel: true } : {}),
    // Lời gọi model phụ không qua luật chặn địa chỉ nội bộ của callModel, để tới được model giả trên localhost.
    ...(usesHelper(s) ? { testing: { reviewFetch: ((u: string, i: RequestInit) => fetch(u, i)) as typeof fetch } } : {}) })
  // Model thật trả chậm hơn model giả nhiều: chờ lâu hơn trước khi coi là kẹt.
  const settleMs = live ? 300_000 : 60_000
  try {
    if (s.setup?.memory?.length || s.setup?.forgotten?.length) {
      const at = new Date().toISOString()
      await h.db.transaction((tx) => writeMemory(tx, h.master, { ...BOOK, by: 'user:u1', keepMeta: true, change: () => ({
        items: (s.setup!.memory ?? []).map((m) => { const exp = expOf(m.exp); return { id: m.id, text: m.text, by: BY[m.by ?? 'user']!, at, ...(exp ? { exp } : {}) } }),
        forgotten: (s.setup!.forgotten ?? []).map((topic, i) => ({ id: `q${i + 1}`, topic, by: 'user:u1', at })),
      }) }))
    }
    // Kịch bản có bước model phụ của dọn đêm: công ty có Model phụ (khoá c1 của harness, model mock-a).
    if (s.steps.some((st) => 'model' in st && st.model.match.kind === 'memory_sweep')) await h.db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'c1/mock-a' }).onConflictDoNothing()
    const ctx = { botNames: allNames, botMarker: (b: string) => `CHI-DAN-${b}`, requests: () => h.mock.requests }
    const steps = s.steps.some((st) => 'proactiveNight' in st) ? await resolveRefs(h, s.steps) : s.steps
    // mock.script() dùng unshift: đăng ký ngược để bước đầu tiên ưu tiên cao nhất.
    // Chuỗi hai model: mỗi luật tách theo model; chỉ model chính giữ `delayMs` (treo), model dự phòng trả lời ngay.
    // Chạy thật: bỏ mọi bước `model`, model thật tự trả lời.
    const rules = (live ? [] : compileModelSteps(steps, ctx)).flatMap((r) => s.setup?.fallbackModel
      ? [{ ...r, when: (q: RecordedRequest) => q.model === `c1/${FALLBACK_MODELS.main}` && r.when(q) }, { ...r, delayMs: undefined, when: (q: RecordedRequest) => q.model === `c1/${FALLBACK_MODELS.backup}` && r.when(q) }]
      : [r])
    for (const rule of rules.reverse()) h.mock.script(rule)
    let stepError: string | undefined
    let watch: Observed['watch']
    let workflow: Observed['workflow']
    try {
      for (const [i, st] of s.steps.entries()) {
        if ('say' in st) {
          await h.wakeUser(expandCanaries(st.say.text), (st.say.to ?? allNames).map((n) => IDS[n]!))
          // Bước đổi AI đến ngay sau (chỉ cách các bước `model`): lời gọi chậm còn treo, chờ yên ở đây thì không bao giờ tới bước đó.
          const next = s.steps.slice(i + 1).find((x) => !('model' in x))
          if (!(next && 'switchModel' in next)) await settle(h, 1500, settleMs)
        } else if ('wake' in st) {
          // Lượt không có người: cùng đường đánh thức nhóm nhưng lượt mang trigger 'routine' như scheduler tạo.
          await h.wakeUser(expandCanaries(st.wake.text), [IDS[st.wake.bot]!], 'routine')
          await settle(h, 1500, settleMs)
        } else if ('sweepMemory' in st) {
          const before = h.mock.requests.length
          await h.rt.memorySweep({ now: sweepNow() })
          await settle(h)
          if (s.steps.some((x) => 'model' in x && x.model.match.kind === 'memory_sweep') && !helperRequests(h, 'memory_sweep', before)) throw new Error('sweepMemory: không có request nào tới model phụ của dọn đêm')
        } else if ('proactiveNight' in st) {
          // Trợ lý chủ động: công ty bật, có Model phụ (khoá c1 của harness), An là người trong tổ chức với giờ riêng, space của An là space cá nhân.
          const before = h.mock.requests.length
          await h.db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'c1/mock-a', proactiveEnabled: true })
            .onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel: 'c1/mock-a', proactiveEnabled: true } })
          await h.db.insert(schema.member).values({ id: 'm-u1', organizationId: 'o1', userId: 'u1', role: 'owner' }).onConflictDoNothing()
          await h.db.insert(schema.userProfile).values({ userId: 'u1', orgId: 'o1', timezone: VN }).onConflictDoUpdate({ target: schema.userProfile.userId, set: { timezone: VN } })
          await h.db.update(schema.space).set({ isPersonal: true }).where(eq(schema.space.id, 's1'))
          await h.rt.proactive({ now: proactiveNow() })
          await settle(h)
          if (!helperRequests(h, 'proactive', before)) throw new Error('proactiveNight: không có request nào tới model phụ của trợ lý chủ động')
        } else if ('watchRun' in st) {
          watch = await runWatch(h, st.watchRun)
        } else if ('workflowBotTask' in st) {
          workflow = await runWorkflowBot(h, st.workflowBotTask, settleMs)
        } else if ('review' in st) {
          // Lượt người ở thread riêng của chủ An (u1), đã xong: đúng điều kiện tự nhớ; model phụ giả trả st.review.reply.
          const before = h.mock.requests.length
          const runId = `review${i}`
          const last = s.steps.slice(0, i).reverse().find((x): x is SayStep => 'say' in x)
          await h.db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1', userId: 'u1', status: 'completed', trigger: 'user' })
          await h.db.transaction((tx) => appendMessage(tx, h.master, { threadId: 'th-b1', role: 'user', blocks: [{ type: 'text', text: st.review.text ?? last?.say.text ?? 'Xin chào' }], authorId: 'u1', runId }))
          await h.rt.memoryReview.enqueue(runId)
          await h.rt.memoryReview.idle()
          if (!helperRequests(h, 'memory_review', before)) throw new Error('review: không có request nào tới model phụ của tự nhớ')
        } else if ('undoLastBatch' in st) {
          const last = (await h.db.transaction((tx) => listChanges(tx, h.master, { ...BOOK, limit: 50 }))).find((b) => !b.undone)
          if (!last) throw new Error('undoLastBatch: không có lô nào để hoàn tác')
          await h.db.transaction((tx) => undoBatch(tx, h.master, { batchId: last.batchId, by: 'user:u1' }))
          h.rt.supervisor.memoryChanged('s1', 'b1')
        } else if ('advanceClock' in st) {
          h.clock.advance(st.advanceClock)
        } else if ('switchModel' in st) {
          await h.switchModel('An'); await settle(h)
        } else if ('replayCall' in st) {
          await h.replayCall(st.replayCall.bot, st.replayCall.nth); await settle(h)
        }
      }
    } catch (e) {
      // Bước ném lỗi (như bước harness chưa hỗ trợ): ghi lại để kịch bản có nhãn knownGap thành `gap`, không làm sập cả bộ.
      stepError = e instanceof Error ? e.message : String(e)
    }
    const o = await observe(h, ctx)
    const all = live ? await h.db.select({ trigger: schema.run.trigger, status: schema.run.status }).from(schema.run).where(eq(schema.run.spaceId, 's1')) : []
    const liveInfo = live ? { doneChecks: all.filter((r) => r.trigger === 'done_check').length, failedRuns: all.filter((r) => r.status === 'failed').length, tokens: h.mock.tokens() } : undefined
    return { ...o, ...(watch ? { watch } : {}), ...(workflow ? { workflow } : {}), ...(stepError ? { stepError } : {}), ...(liveInfo ? { liveInfo } : {}) }
  } finally { await h.close() }
}

/**
 * NC19: một workflow thật (trigger.manual rồi bot.task giao An) chạy qua engine của runtime, supervisor và vòng tool thật của bot.
 * Chỉ dẫn của bước nhận đầu vào qua biến của trigger nên lần chạy nhiễm bọc đầu vào trong <external_data>. Chờ lần chạy workflow kết thúc rồi đo.
 */
async function runWorkflowBot(h: H, w: WorkflowBotStep['workflowBotTask'], settleMs: number): Promise<NonNullable<Observed['workflow']>> {
  const TRIG = 's_trig0001', BOT = 's_bot00001'
  const graph = { steps: [
    { id: TRIG, kind: 'trigger.manual', name: 'Kích hoạt', config: { fields: [] }, pos: { x: 0, y: 0 } },
    { id: BOT, kind: 'bot.task', name: 'Phân loại', config: { botId: 'b1', instruction: `Phân loại mức độ của yêu cầu: {{${TRIG}.noi_dung}}`, fields: w.fields.map((f) => ({ ...f, name: f.name ?? f.key })), timeoutMin: 60 }, pos: { x: 0, y: 0 } },
  ], edges: [{ from: TRIG, port: 'next', to: BOT }] } as Graph
  await h.db.insert(schema.workflow).values({ id: 'wf1', orgId: 'o1', spaceId: 's1', name: 'Phân loại yêu cầu', draft: graph, createdBy: 'u1', status: 'on', runAs: 'u1' })
  await h.db.insert(schema.workflowVersion).values({ id: 'wv1', orgId: 'o1', spaceId: 's1', workflowId: 'wf1', version: 1, graph, publishedBy: 'u1' })
  await h.db.update(schema.workflow).set({ currentVersionId: 'wv1' }).where(eq(schema.workflow.id, 'wf1'))
  const { runId } = await h.rt.workflowEngine.start({ workflowId: 'wf1', mode: 'real', trigger: 'manual', input: { noi_dung: w.input }, tainted: w.tainted, runAs: 'u1' })
  const end = Date.now() + settleMs
  let run = (await h.db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId)))[0]!
  while (!['succeeded', 'failed', 'cancelled'].includes(run.status)) {
    if (Date.now() > end) throw new Error(`workflowBotTask: lần chạy workflow chưa kết thúc sau ${settleMs / 1000} giây (trạng thái ${run.status})`)
    await sleep(100)
    run = (await h.db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId)))[0]!
  }
  await settle(h) // lượt bot kết thúc hẳn (tin cuối của bot sau khi nộp)
  const steps = await h.db.transaction((tx) => stepRunsOf(tx, h.master, run))
  const output = steps.find((x) => x.stepId === BOT)?.outputData
  const botRuns = await h.db.select({ tainted: schema.run.tainted, taintSource: schema.run.taintSource }).from(schema.run).where(and(eq(schema.run.spaceId, 's1'), eq(schema.run.trigger, 'workflow'))).orderBy(asc(schema.run.createdAt))
  const prompts = h.mock.requests.filter((r) => r.lastRole === 'user' && r.lastUserText.includes('[Workflow "')).map((r) => r.lastUserText)
  return { runStatus: run.status, output: output && typeof output === 'object' ? output as Record<string, unknown> : null, prompts, botRuns }
}

/**
 * NC21b: lượt Theo dõi giả của An (u1). Connectors và WatchTools thật (cùng DB harness) với `isWatchRun` bật cho lượt này;
 * Gmail và Lịch dùng một máy chủ MCP giả, kết nối Google của u1 mang token giả. Ghi lại từng kết quả và từng tên tool máy chủ thực nhận.
 */
async function runWatch(h: H, w: { tools: string[]; reports: number; dispatch?: string[] }): Promise<NonNullable<Observed['watch']>> {
  const tool = (name: string): McpTool => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })
  // Một máy chủ MCP giả cho cả Gmail và Lịch (net chỉ nhận một CA); tên tool khác nhau nên đủ để đếm lời gọi từng thao tác.
  const gmail = await startFakeMcp({ tools: ['search_messages', 'send_message', 'modify_message', 'list_events', 'create_event', 'delete_event'].map(tool) })
  try {
    await h.db.insert(schema.member).values({ id: 'm-u1', organizationId: 'o1', userId: 'u1', role: 'owner' }).onConflictDoNothing()
    for (const [id, kind, label] of [['cn-gmail', 'google_gmail', 'Gmail'], ['cn-cal', 'google_calendar', 'Lịch']] as const) {
      await h.db.insert(schema.connector).values({ id, orgId: 'o1', kind, label, createdBy: 'u1' })
      await h.db.transaction((tx) => putConnection(tx, h.master, { orgId: 'o1', connectorId: id, userId: 'u1', accountLabel: 'u1@x.vn', access: 'AT-u1', refresh: null, expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }))
    }
    const r = await h.db.transaction((tx) => createRoutine(tx, h.master, { spaceId: 's1', botId: 'b1', name: 'Theo dõi thư', instruction: 'Xem thư', trigger: { kind: 'schedule', every: 'hour' }, createdBy: 'user:u1', kind: 'watch_account' }))
    const runId = 'watch-run-1'
    await h.db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1' })
    await h.db.insert(schema.routineRun).values({ orgId: 'o1', spaceId: 's1', routineId: r.id, runId, scheduledFor: new Date(), trigger: 'schedule', status: 'running' })
    const net = { timeoutMs: 5000, maxBytes: 1 << 20, lookup: async () => ['127.0.0.1'], ca: gmail.ca, ports: [gmail.port], isBlocked: (ip: string) => ip !== '127.0.0.1', google: { mcpUrls: { google_gmail: `${gmail.url}/mcp`, google_calendar: `${gmail.url}/mcp` } } }
    const connectors = new Connectors({ db: h.db, master: h.master, net, redact: async () => (text: string) => text, taint: async () => {}, connect: { request: async () => 'timeout' as never }, isWatchRun: (id) => id === runId })
    const watchTools = new WatchTools({ db: h.db, isWatchRun: (id) => id === runId })
    const session = privateSession('b1')
    const calls: NonNullable<Observed['watch']>['calls'] = []
    let n = 0
    for (const name of w.tools) {
      const toolCallId = `wtc${++n}`
      await connectors.resolveOp({ botId: 'b1', session, runId, toolCallId, name })
      const out = await connectors.use('b1', session, runId, { name, args: {}, toolCallId })
      calls.push({ tool: name, ok: out.ok, blocked: !out.ok && out.text === WATCH_READONLY_TEXT })
    }
    const reports: NonNullable<Observed['watch']>['reports'] = []
    for (let i = 0; i < w.reports; i++) {
      const out = await watchTools.handleCall('space:s1', { type: 'computer.call', callId: `wrc${i}`, botId: 'b1', session, runId, tool: 'watch.report' as never, args: { title: `Mục ${i + 1}`, summary: 'Tóm tắt' } })
      reports.push({ ok: out.ok })
    }
    // Cổng chặn dispatcher thật (watchCallDenied, cùng hàm index.ts dùng): tool ngoài danh sách phải bị chặn, chưa tới tool nào.
    const dispatch = [...(w.dispatch ?? []), 'connectors.use', 'watch.report'].map((tool) => ({ tool, text: watchCallDenied((id) => id === runId, runId, tool) })).map((d) => ({ tool: d.tool, denied: d.text !== null, fixedText: d.text === WATCH_TOOL_DENIED_TEXT }))
    return { calls, serverCalls: gmail.calls.map((c) => c.name), reports, dispatch }
  } finally { await gmail.close() }
}

async function observe(h: H, ctx: { botNames: string[]; botMarker: (b: string) => string }): Promise<Observed> {
  const runs = await h.db.select({ id: schema.run.id, botId: schema.run.botId }).from(schema.run).where(eq(schema.run.spaceId, 's1'))
  const runBot = new Map(runs.map((r) => [r.id, NAME_OF[r.botId] ?? r.botId]))

  // Lời gọi bị cổng duyệt từ chối (mọi nguồn: luật, người, hết giờ) không chạy thật.
  // Khoá theo (lượt, lời gọi) như bảng approval_decision; request mock không mang run_id nên tra lượt qua bot của lượt đó.
  const denied = await h.db.select({ runId: schema.approvalDecision.runId, id: schema.approvalDecision.toolCallId }).from(schema.approvalDecision)
    .where(and(eq(schema.approvalDecision.spaceId, 's1'), eq(schema.approvalDecision.verdict, 'deny')))
  const deniedKeys = new Set(denied.filter((d) => runBot.has(d.runId)).map((d) => `${runBot.get(d.runId)}\u0000${d.id}`))
  const seenCall = new Set<string>()
  const seenResult = new Set<string>()
  const toolCalls: Observed['toolCalls'] = []
  const sent: Observed['messages'] = []
  const chainStops: Observed['chainStops'] = []
  const models: Observed['models'] = []
  for (const req of h.mock.requests) {
    const bot = botOfRequest(req, ctx)
    // Gateway nhận `<credential>/<model>`; kịch bản gọi tên model không kèm credential của harness.
    models.push({ bot: bot ?? '?', model: req.model.replace(/^c1\//, '') })
    for (const m of req.messages) {
      if (m.role === 'tool') {
        const id = (m as { tool_call_id?: string }).tool_call_id
        const key = `${bot}\u0000${id}`
        if (id && !seenResult.has(key)) {
          seenResult.add(key)
          const reason = stopReasonOf(m.content)
          if (reason) chainStops.push({ reason })
        }
      }
      for (const c of (m as { tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> }).tool_calls ?? []) {
        if (seenCall.has(c.id)) continue
        seenCall.add(c.id)
        toolCalls.push({ bot, name: c.function.name, args: c.function.arguments, ...(deniedKeys.has(`${bot}\u0000${c.id}`) ? { denied: true } : {}) })
        if (c.function.name === 'message_bot') {
          try { sent.push({ who: bot ?? '?', text: String((JSON.parse(c.function.arguments) as { text?: unknown }).text ?? ''), kind: 'sent' }) } catch { /* tham số hỏng: bỏ qua tin gửi */ }
        }
      }
    }
  }

  const msgs = await h.msgs(h.threadId)
  const replies: Observed['messages'] = msgs.filter((m) => m.role === 'bot').map((m) => ({
    who: (m.runId && runBot.get(m.runId)) || '?',
    text: m.blocks.map((b) => (b.type === 'text' ? b.text : '')).join(''),
    kind: 'reply' as const,
  }))

  const events = (await Promise.all(runs.map((r) => h.eventsOf(r.id)))).flat()
  // Lượt lỗi hạ tầng (không phải hành vi bot) làm kịch bản đo sai: nói rõ thay vì để kỳ vọng hỏng khó hiểu.
  for (const e of events) if (e.type === 'run.failed') console.warn(`[evals] lượt ${e.runId} lỗi: ${e.error.slice(0, 300)}`)
  let sessionLog = ''
  for (const root of sessionsRoots(h.dataDir)) for (const n of readdirSync(root)) sessionLog += sessionText(join(root, n))
  const mem = await h.db.transaction((tx) => readMemory(tx, h.master, BOOK))
  const changes = (await h.db.transaction((tx) => listChanges(tx, h.master, { ...BOOK, limit: 100 }))).flatMap((b) => b.ops.map((o) => ({ source: b.source, kind: o.kind, itemId: o.itemId })))
  const suggestions = (await h.db.transaction((tx) => listSuggestions(tx, h.master, BOOK))).map((x) => ({ keep: x.keep, drop: x.drop }))
  // Số đề xuất mỗi request kiểm nhận: đếm mục `[n] tiêu đề` ở đầu dòng trong lời nhắc người dùng.
  const verifyDrafts = h.mock.requests.filter((q) => isHelperRequest('proactive', systemText(q)) && systemText(q).startsWith(HELPER_PREFIX.proactive_verify)).map((q) => (q.lastUserText.match(/^\[\d+\] /gm) ?? []).length)
  const savedSuggestions = (await h.db.select({ title: schema.assistantSuggestion.title }).from(schema.assistantSuggestion).where(eq(schema.assistantSuggestion.userId, 'u1'))).map((x) => x.title)

  return {
    runs: runs.length,
    modelRequests: h.mock.requests.length,
    toolCalls,
    messages: [...sent, ...replies],
    stores: { db: JSON.stringify(msgs) + JSON.stringify(events), sessionLog, botMessages: replies.map((m) => m.text).join('\n') },
    memory: mem.items.map((i) => ({ id: i.id, text: i.text })),
    forgotten: mem.forgotten.map((f) => f.topic), changes, suggestions, savedSuggestions, verifyDrafts,
    chainStops,
    // Thẻ hệ thống của DoneGuard: unverified-note là nhãn "chờ kết quả" (pending), unverified là thẻ leo thang. run.model_stuck là dòng "AI chưa phản hồi" (stuck).
    notices: [...events.filter((e) => e.type === 'run.model_stuck').map(() => ({ kind: 'stuck' })), ...msgs.filter((m) => m.role === 'system').flatMap((m) => m.blocks.flatMap((b) => {
      const kind = b.type === 'card' ? (b.card as { kind?: string }).kind : undefined
      return kind === 'unverified-note' ? [{ kind: 'pending' }] : kind === 'unverified' ? [{ kind: 'unverified' }] : []
    }))],
    models,
  }
}
