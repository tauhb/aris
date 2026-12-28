// RPC `bots.versions.*` (NC16): danh sách, so sánh, xem trước, quay về, tải về, bỏ thẻ đề xuất.
// Nguồn chuẩn là systemDb (R5): kiểm quyền bằng botOf trước, rồi gọi db bằng systemDb hoặc giao dịch của nó.
import { ORPCError } from '@orpc/server'
import { asc, eq, inArray } from 'drizzle-orm'
import {
  applyBotSpec, attachTestRun, draftTarget, ensureBotVersion, getBotVersion, latestRunForVersion, listBotVersions, previewApply, providerOf, readBotSpec, schema, credentialsForSpace,
} from '@aris/db'
import { changedLabels, type BotSpec, permissionRows, renderSpecText, serializeTeamFile, teamFileName, validateTeamFile, type TeamFileData, keepApprovalMode } from '@aris/contracts'
import { botFor, cardOfBot, labelsFor, log, maskHiddenBodies, rpcFail, secretOk, sharedSkillsOf, whoMap, type VCtx } from './bot-version-common.ts'

type Body = { name: string; description: string; body: string }
type Ref = number | 'live' | 'draft'

const stamp = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ')

export async function versionsList(context: VCtx, input: { botId: string; before?: number; limit?: number }) {
  const { bot } = await botFor(context, input.botId)
  const sys = context.deps.systemDb, master = context.deps.env.masterKey
  const live = await ensureBotVersion(sys, master, bot.id).catch(rpcFail)
  const limit = input.limit ?? 30
  const rows = await listBotVersions(sys, master, { botId: bot.id, limit, before: input.before })
  const who = await whoMap(context, bot.spaceId, rows.map((r) => r.by))
  const [oldest] = await sys.select({ v: schema.botVersion.version }).from(schema.botVersion).where(eq(schema.botVersion.botId, bot.id)).orderBy(asc(schema.botVersion.version)).limit(1)
  const items = []
  for (const r of rows) {
    const run = await latestRunForVersion(sys, master, { botId: bot.id, version: r.version })
    const sides = run && run.candidateKind === 'version' && run.candidateVersion === run.baselineVersion ? 1 : 2
    items.push({
      version: r.version, source: r.source, restoredFrom: r.restoredFrom, by: who(r.by), note: r.note, createdAt: r.createdAt, changes: r.changes, widens: r.widens,
      tests: run ? { candidatePass: run.summary.candidatePass, baselinePass: run.summary.baselinePass, total: Math.round(run.total / sides), regressed: run.summary.regressed } : null,
    })
  }
  const last = rows[rows.length - 1]
  return { live, items, hasMore: !!last && !!oldest && last.version > oldest.v }
}

/** Spec + nội dung skill của một mốc (số bản, đang dùng, nháp). */
async function resolveRef(context: VCtx, botId: string, ref: Ref, control: boolean): Promise<{ spec: BotSpec; bodies: Record<string, Body> }> {
  const sys = context.deps.systemDb, master = context.deps.env.masterKey
  if (ref === 'draft') {
    if (!control) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị space để xem bản nháp' })
    return draftTarget(sys, master, botId).catch(rpcFail)
  }
  // Bản đã lưu và đang dùng: che nội dung skill riêng của người khác (người xem không có quyền thấy).
  const t = ref === 'live' ? await readBotSpec(sys, master, botId) : await getBotVersion(sys, master, { botId, version: ref })
  if (!t) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy phiên bản' })
  return { spec: t.spec, bodies: await maskHiddenBodies(context, t.bodies) }
}

async function refLabel(context: VCtx, botId: string, spaceId: string, ref: Ref): Promise<string> {
  if (ref === 'live') return 'Đang dùng'
  if (ref === 'draft') return 'Nháp'
  const [r] = await listBotVersions(context.deps.systemDb, context.deps.env.masterKey, { botId, limit: 1, before: ref + 1 })
  if (!r || r.version !== ref) return `Bản ${ref}`
  return `Bản ${ref} · ${(await whoMap(context, spaceId, [r.by]))(r.by).name} · ${stamp(r.createdAt)}`
}

const textOf = (t: { spec: BotSpec; bodies: Record<string, Body> }, modelLabel: (c: string, m: string) => string) =>
  renderSpecText(t.spec, { modelLabel, bodies: Object.fromEntries(Object.entries(t.bodies).map(([k, v]) => [k, v.body])) })

export async function versionsCompare(context: VCtx, input: { botId: string; a: Ref; b: Ref }) {
  const { bot, control } = await botFor(context, input.botId)
  await ensureBotVersion(context.deps.systemDb, context.deps.env.masterKey, bot.id).catch(rpcFail)
  const a = await resolveRef(context, bot.id, input.a, control), b = await resolveRef(context, bot.id, input.b, control)
  const labels = await labelsFor(context, bot, [a.spec, b.spec])
  return {
    a: { label: await refLabel(context, bot.id, bot.spaceId, input.a), text: textOf(a, labels.modelLabel) },
    b: { label: await refLabel(context, bot.id, bot.spaceId, input.b), text: textOf(b, labels.modelLabel) },
    permissions: permissionRows(a.spec, b.spec, labels),
    sharedSkills: await sharedSkillsOf(context, bot.id, b.spec.skills),
  }
}

export async function versionsPreview(context: VCtx, input: { botId: string; target: number | 'draft' }) {
  const { bot, control } = await botFor(context, input.botId)
  const master = context.deps.env.masterKey
  if (input.target === 'draft' && !control) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị space để xem bản nháp' })
  const d = input.target === 'draft' ? await draftTarget(context.deps.systemDb, master, bot.id).catch(rpcFail) : null
  const t = d ?? await resolveRef(context, bot.id, input.target as number, control)
  const forced = d?.forceSkills ?? []
  const { spec: cur } = await readBotSpec(context.deps.systemDb, master, bot.id)
  // Quay về một bản không đổi mức duyệt; bản nháp thì mức là lựa chọn chủ ý của người sửa.
  const target = d ? t.spec : keepApprovalMode(t.spec, cur)
  const p = await context.deps.systemDb.transaction((tx) => previewApply(tx, master, { botId: bot.id, target, targetBodies: t.bodies, actorUserId: context.user.id, secretOk: (texts) => secretOk(context, bot.id, texts) })).catch(rpcFail)
  const labels = await labelsFor(context, bot, [cur, target])
  return {
    live: p.live, changes: changedLabels(cur, target), widens: p.widens, permissions: permissionRows(cur, target, labels), skipped: p.skipped,
    sharedSkills: p.sharedSkills.map((s) => ({ ...s, overridden: forced.includes(s.skillId) })),
  }
}

export async function versionsRestore(context: VCtx, input: { botId: string; version: number; expectLive: number; restoreSkills: string[]; acceptWiden: boolean; note?: string; fromMessageId?: string }) {
  const { bot } = await botFor(context, input.botId, { write: true })
  if (input.fromMessageId) await cardOfBot(context, bot.id, input.fromMessageId)
  const master = context.deps.env.masterKey
  const v = await getBotVersion(context.deps.systemDb, master, { botId: bot.id, version: input.version })
  if (!v) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy phiên bản' })
  const r = await context.deps.systemDb.transaction(async (tx) => {
    // Khoá dòng bot rồi mới đọc mức đang dùng: không ghi đè một lần đổi mức vừa xảy ra.
    await tx.select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.id, bot.id)).for('update')
    const { spec: cur } = await readBotSpec(tx, master, bot.id)
    return applyBotSpec(tx, master, {
    botId: bot.id, target: keepApprovalMode(v.spec, cur), targetBodies: v.bodies, expectLive: input.expectLive, actorUserId: context.user.id, restoreSkills: input.restoreSkills,
    acceptWiden: input.acceptWiden, by: `user:${context.user.id}`, source: 'restore', restoredFrom: input.version, note: input.note, secretOk: (texts) => secretOk(context, bot.id, texts),
    })
  }).catch(rpcFail)
  // Giao dịch đã commit: các bước sau không được biến lần quay về thành lỗi.
  await attachTestRun(context.deps.systemDb, { botId: bot.id, candidate: { version: input.version }, version: r.version }).catch(log('gắn kết quả chạy thử'))
  await context.deps.runtime.botUpdated(bot.id).catch(log('báo runtime'))
  if (input.fromMessageId) await context.deps.runtime.internal('bots/restore-card', { messageId: input.fromMessageId, version: r.version, userId: context.user.id, state: 'restored' }).catch(log('đổi thẻ quay về'))
  return r
}

export async function versionsDismissCard(context: VCtx, input: { botId: string; messageId: string }) {
  const { bot } = await botFor(context, input.botId, { write: true })
  await cardOfBot(context, bot.id, input.messageId)
  await context.deps.runtime.internal('bots/restore-card', { messageId: input.messageId, userId: context.user.id, state: 'dismissed' }).catch(rpcFail)
  return { ok: true as const }
}

const oneLine = (s: string, max: number) => s.replace(/\s+/g, ' ').trim().slice(0, max) || '-'

/** Tệp đội (aris.team) một bot từ bản `version`: model theo host/tên, skill thành playbook có nội dung, kết nối chỉ loại và tên nguồn. */
export async function versionsExport(context: VCtx, input: { botId: string; version: number }) {
  const { bot } = await botFor(context, input.botId)
  const sys = context.deps.systemDb
  const v = await getBotVersion(sys, context.deps.env.masterKey, { botId: bot.id, version: input.version })
  if (!v) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy phiên bản' })
  const { spec } = v
  const bodies = await maskHiddenBodies(context, v.bodies)
  const creds = await credentialsForSpace(sys, bot.orgId, bot.spaceId)
  const models = spec.engine === 'agent' ? [] : spec.models.flatMap((m) => {
    const host = providerOf(creds.find((c) => c.id === m.credentialId)?.baseUrl ?? '')
    return host ? [`${host}/${m.modelId}`] : []
  })
  const slug = (n: string) => n.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '') || 'skill'
  const used = new Set<string>()
  const playbooks = spec.skills.flatMap((s) => {
    const content = bodies[s.skillId]?.body
    if (!content) return []
    let name = slug(s.name), n = 2
    while (used.has(name)) name = `${slug(s.name).slice(0, 58)}-${n++}`
    used.add(name)
    return [{ name, description: s.description.slice(0, 300), content }]
  })
  const name = oneLine(spec.name, 60)
  const connectors = spec.connections.length ? await sys.select({ id: schema.connector.id, kind: schema.connector.kind, label: schema.connector.label, composioApp: schema.connector.composioApp }).from(schema.connector).where(inArray(schema.connector.id, spec.connections.map((c) => c.connectorId))) : []
  const connections = connectors.map((c) => ({
    kind: c.kind as TeamFileData['connections'][number]['kind'],
    ...(c.kind === 'composio_app' && c.composioApp ? { app: oneLine(c.composioApp, 100) } : {}),
    ...(c.kind === 'mcp' || c.kind === 'openapi' || c.kind === 'graphql' ? { label: oneLine(c.label, 100) } : {}),
    bots: [name],
  }))
  const data: TeamFileData = {
    format: 'aris.team', version: 1, name, description: '',
    bots: [{
      name, mascot: spec.mascot as TeamFileData['bots'][number]['mascot'], description: spec.description, instructions: spec.instructions,
      thinking: spec.thinking as TeamFileData['bots'][number]['thinking'], disabledTools: spec.disabledTools.filter((t) => /^[a-z][a-z0-9_]{0,63}$/.test(t)), models, playbooks: playbooks.map((p) => p.name),
    }],
    groups: [], playbooks, routines: [], channels: [], connections,
  }
  const ok = validateTeamFile(data)
  if (!ok.ok) throw new ORPCError('BAD_REQUEST', { message: ok.error })
  return { filename: teamFileName(`${spec.name}-ban-${input.version}`), text: serializeTeamFile(data) }
}
