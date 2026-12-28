import { randomUUID } from 'node:crypto'
import { ORPCError } from '@orpc/server'
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import { archivePluginInstall, freeCloneName, isAdminRole, readSkill, saveSkill, schema, setOrgSkillScope, withTenant, type OrgScope, type PluginManifest, type PluginTaken, type Tenant, type Tx } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { adminWrite, assertScope, refreshOrg, scopeOrAll } from '../admin/guard.ts'
import { scopeTextOf } from '../admin/plugins-api.ts'
import { connectNoAuth, oauthCallbackUrl } from '../connect.ts'
import { versionedSkill } from '../bot-versions.ts'
import { assertMemberInstall, canInstall, inScopeForUser, sourceNetOf } from '../install-policy.ts'
import { McpSetupError, mcpOAuthConfig, probeMcp, registerMcpClient } from '../mcp-oauth.ts'
import { analyzePlugin, type PluginAnalysis, type PluginMcp, type PluginSkill } from './analyze.ts'
import { downloadTarball, GITHUB_MSG, parsePluginUrl, PluginSourceError, repoUrlOf, resolveCommit, type GithubClient, type PluginRef } from './github.ts'
import { filesFromTar, readTarGz, TarError } from './tar.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string; role: 'owner' | 'admin' | 'member' }
type Install = typeof schema.pluginInstall.$inferSelect
type Plugin = Extract<PluginAnalysis, { kind: 'plugin' }>
const MSG = {
  notFound: 'Không tìm thấy plugin này', manage: 'Chỉ người cài (hay quản trị với plugin công ty) mới đổi được plugin này',
  empty: 'Plugin không có skill hay MCP nào lấy được', changed: 'Bản mới đã đổi từ lúc kiểm; bấm Kiểm bản mới lại', moved: 'Plugin vừa được sửa ở nơi khác. Tải lại trang rồi thử lại.', noSpace: 'Bạn chưa ở space nào',
  newCommit: 'Repo vừa có commit mới, xem trước lại',
  newer: 'Có bản mới hơn, kiểm lại',
  updateOff: 'Công ty đang tắt việc tự cài; nhờ quản trị cập nhật',
  notPlugin: 'Đường dẫn trỏ tới marketplace; chọn một plugin trước', notSkill: 'Không tìm thấy skill của plugin này',
  tooFast: 'Bạn xem trước plugin nhiều quá. Đợi một phút rồi thử lại.', busy: 'Đang phân tích plugin khác, thử lại sau ít giây.',
} as const
const bad = (message: string) => new ORPCError('BAD_REQUEST', { message })
const log = (e: unknown) => console.error('[plugin] không báo được runtime:', (e as Error).message)

/** Số lần phân tích plugin cùng lúc trong cả tiến trình: giải nén gzip chặn vòng lặp sự kiện và giữ tới 20 MB bộ nhớ mỗi lần. */
const MAX_ANALYSES = 2
let analysing = 0
/** Số lần phân tích của mỗi người trong một phút (đếm trong bộ nhớ như sources/service.ts). */
const hitsOf = new Map<string, number[]>()
function analysisBudget(ctx: Ctx): void {
  const now = Date.now(), hits = (hitsOf.get(ctx.user.id) ?? []).filter((t) => now - t < 60_000)
  if (hits.length >= ctx.deps.env.sourcePreviewPerMinute) { hitsOf.set(ctx.user.id, hits); throw new ORPCError('TOO_MANY_REQUESTS', { message: MSG.tooFast }) }
  hits.push(now)
  hitsOf.set(ctx.user.id, hits)
  if (hitsOf.size > 10_000) for (const [k, v] of hitsOf) if (!v.some((t) => now - t < 60_000)) hitsOf.delete(k)
}

async function githubOf(ctx: Ctx): Promise<GithubClient> {
  return { apiUrl: ctx.deps.env.githubApiUrl, codeloadUrl: ctx.deps.env.githubCodeloadUrl, token: ctx.deps.env.githubToken, net: await sourceNetOf(ctx.deps, ctx.orgId) }
}

/** Tên skill đã có của người cài (cá nhân) hay của công ty, cộng skill có sẵn (Office) để không che chúng. `except`: skill của chính bản cài (khi cập nhật). */
async function takenNames(ctx: Ctx, company: boolean, except: string | null = null): Promise<Set<string>> {
  const sk = schema.skill
  const where = company ? and(eq(sk.orgId, ctx.orgId), eq(sk.ownerKind, 'org')) : and(eq(sk.ownerUserId, ctx.user.id), eq(sk.ownerKind, 'user'))
  const rows = await ctx.deps.systemDb.select({ name: sk.name, installId: sk.installId }).from(sk).where(and(where, isNull(sk.archivedAt)))
  const builtin = await ctx.deps.runtime.skills<{ skills?: Array<{ name: string }> }>('GET', '/builtin').catch(() => null)
  return new Set([...rows.filter((r) => except === null || r.installId !== except).map((r) => r.name), ...(builtin?.skills ?? []).map((s) => s.name)])
}

/** Tải và phân tích đúng commit (không chạy gì). Lỗi GitHub, tarball, marketplace thành BAD_REQUEST có câu tiếng Việt. */
async function fetchAnalysis(ctx: Ctx, ref: PluginRef, sha: string, root: string, pick: string | null | undefined, taken: Set<string>): Promise<PluginAnalysis> {
  analysisBudget(ctx)
  if (analysing >= MAX_ANALYSES) throw new ORPCError('TOO_MANY_REQUESTS', { message: MSG.busy })
  analysing++
  try {
    const gz = await downloadTarball(await githubOf(ctx), { owner: ref.owner, repo: ref.repo, sha })
    return analyzePlugin({ ...filesFromTar(readTarGz(gz)), root, repoName: ref.repo, taken, pick: pick ?? null })
  } catch (e) {
    if (e instanceof PluginSourceError || e instanceof TarError) throw bad(e.message)
    throw e
  } finally { analysing-- }
}
function refOf(url: string): PluginRef {
  const r = parsePluginUrl(url)
  if (!r) throw bad(GITHUB_MSG.url)
  return r
}
async function commitOf(ctx: Ctx, r: PluginRef): Promise<{ sha: string; ref: string }> {
  try { return await resolveCommit(await githubOf(ctx), r) } catch (e) { if (e instanceof PluginSourceError) throw bad(e.message); throw e }
}
const takenView = (a: Plugin) => [
  ...a.skills.map((s) => ({ type: 'skill' as const, name: s.name, detail: s.renamedFrom ? 'Đổi tên vì trùng' : 'Skill', description: s.description, renamedFrom: s.renamedFrom ?? null })),
  ...a.mcp.map((m) => ({ type: 'mcp' as const, name: m.name, detail: 'MCP từ xa', description: m.url, renamedFrom: null })),
]

export async function pluginsPreview(ctx: Ctx, input: { url: string; pick?: string | null }, company = false) {
  if (!company) await assertMemberInstall(ctx)
  const r = refOf(input.url)
  const { sha, ref } = await commitOf(ctx, r)
  const a = await fetchAnalysis(ctx, r, sha, r.subdir, input.pick, await takenNames(ctx, company))
  const repoUrl = repoUrlOf(r)
  if (a.kind === 'marketplace') return { kind: 'marketplace' as const, repoUrl, commitSha: sha, plugins: a.plugins }
  // Skill theo tên rồi MCP (bản vẽ cai-plugin): sắp skill theo tên gốc để danh sách ổn định.
  a.skills.sort((x, y) => (x.renamedFrom ?? x.name).localeCompare(y.renamedFrom ?? y.name))
  return { kind: 'plugin' as const, repoUrl, ref, subdir: a.root, commitSha: sha, name: a.name, version: a.version, description: a.description, taken: takenView(a), skipped: a.skipped }
}

type Ready = PluginMcp & { id: string; oauth: Record<string, unknown> | null; noAuth: boolean }
/** Thử từng MCP như "Thêm máy chủ MCP" (R11): không cần đăng nhập → oauth null; cần đăng nhập → đăng ký client động; hỏng → sang "Bỏ qua". */
async function prepareMcp(ctx: Ctx, list: PluginMcp[]): Promise<{ ready: Ready[]; failed: Array<{ path: string; reason: string }> }> {
  const ready: Ready[] = [], failed: Array<{ path: string; reason: string }> = []
  for (const m of list) {
    const id = randomUUID()
    try {
      const probe = await probeMcp(m.url, ctx.deps.env.connectorEgress)
      if (probe.status === 'ok_no_auth') { ready.push({ ...m, id, oauth: null, noAuth: true }); continue }
      if (!probe.auth.registrationUrl) { failed.push({ path: m.name, reason: 'Máy chủ MCP cần quản trị nhập client' }); continue }
      const client = await registerMcpClient(probe.auth.registrationUrl, oauthCallbackUrl(ctx.deps), ctx.deps.env.connectorEgress)
      ready.push({ ...m, id, oauth: { ...mcpOAuthConfig(ctx.deps.env.masterKey, id, probe.auth, client) }, noAuth: false })
    } catch (e) {
      if (e instanceof McpSetupError) { failed.push({ path: m.name, reason: e.message }); continue }
      throw e
    }
  }
  return { ready, failed }
}

/** Space gốc giữ khoá cho skill plugin cá nhân: space Cá nhân của người cài, không có thì space đầu theo tên. */
async function originSpace(ctx: Ctx): Promise<string> {
  const rows = await ctx.deps.systemDb.select({ id: schema.space.id, personal: schema.space.isPersonal, owner: schema.space.ownerId, name: schema.space.name })
    .from(schema.spaceMember).innerJoin(schema.space, eq(schema.space.id, schema.spaceMember.spaceId))
    .where(and(eq(schema.spaceMember.userId, ctx.user.id), eq(schema.spaceMember.orgId, ctx.orgId)))
  const s = rows.find((r) => r.personal && r.owner === ctx.user.id) ?? [...rows].sort((a, b) => a.name.localeCompare(b.name))[0]
  if (!s) throw bad(MSG.noSpace)
  return s.id
}

/** Ghi một skill của bản cài: cá nhân (khoá space gốc, mọi space — R13) hay công ty (khoá công ty, phạm vi bản cài). */
async function writeSkill(tx: Tx, ctx: Ctx, p: { install: { id: string; repoUrl: string; sha: string; company: boolean; scope: OrgScope | null; origin: string | null }; s: PluginSkill }): Promise<string> {
  const base = { ownerUserId: ctx.user.id, name: p.s.name, description: p.s.description, body: p.s.body, source: 'plugin' as const, sourceUrl: `${p.install.repoUrl}/blob/${p.install.sha}/${p.s.path}` }
  const r = p.install.company
    ? await saveSkill(tx, ctx.deps.env.masterKey, { ...base, ownerKind: 'org', orgId: ctx.orgId, spaceId: null })
    : await saveSkill(tx, ctx.deps.env.masterKey, { ...base, spaceId: p.install.origin!, scope: { allSpaces: true, spaceIds: [] } })
  await tx.update(schema.skill).set({ installId: p.install.id }).where(eq(schema.skill.id, r.id))
  if (p.install.company) await setOrgSkillScope(tx, { id: r.id, scope: p.install.scope! })
  return r.id
}

const takenOf = (a: Plugin, mcp: Array<PluginMcp>): PluginTaken[] => [
  ...a.skills.map((s) => ({ type: 'skill' as const, path: s.path, name: s.name, description: s.description, hash: s.hash, ...(s.renamedFrom ? { renamedFrom: s.renamedFrom } : {}) })),
  ...mcp.map((m) => ({ type: 'mcp' as const, path: m.path, name: m.name, url: m.url, transport: m.transport })),
]

/** Báo runtime: skill của các space liên quan và kết nối của bot. Công ty: cả tổ chức. */
async function notify(ctx: Ctx, company: boolean, botIds: string[] = []) {
  if (company) { await refreshOrg(ctx); return }
  const spaces = await ctx.deps.systemDb.select({ id: schema.spaceMember.spaceId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.userId, ctx.user.id), eq(schema.spaceMember.orgId, ctx.orgId)))
  for (const s of spaces) await ctx.deps.runtime.skillsChanged(s.id).catch(log)
  await ctx.deps.runtime.connectorsChanged({ orgId: ctx.orgId, userId: ctx.user.id, botIds }).catch(log)
}

export async function pluginsInstall(ctx: Ctx, input: { url: string; pick?: string | null; commitSha: string }, company: { scope: OrgScope } | null = null) {
  if (!company) await assertMemberInstall(ctx)
  const r = refOf(input.url)
  // Không tin commitSha của client (codeload phục vụ cả commit của fork): server phân giải commit của URL (ghim sẵn thì đúng sha đó, không thì commit mới nhất của ref).
  const { sha: resolved, ref } = await commitOf(ctx, r)
  if (input.commitSha !== resolved) throw new ORPCError('CONFLICT', { message: MSG.newCommit })
  const a = await fetchAnalysis(ctx, r, resolved, r.subdir, input.pick, await takenNames(ctx, !!company))
  if (a.kind !== 'plugin') throw bad(MSG.notPlugin)
  if (!a.skills.length && !a.mcp.length) throw bad(MSG.empty)
  const { ready, failed } = await prepareMcp(ctx, a.mcp)
  const id = randomUUID(), repoUrl = repoUrlOf(r), scope = company ? scopeOrAll(company.scope) : null
  const manifest: PluginManifest = { description: a.description, taken: takenOf(a, ready), skipped: [...a.skipped, ...failed] }
  const origin = company ? null : await originSpace(ctx)
  const run = async (tx: Tx) => {
    if (scope) await assertScope(tx, ctx.orgId, scope)
    await tx.insert(schema.pluginInstall).values({ id, orgId: ctx.orgId, ownerUserId: company ? null : ctx.user.id, repoUrl, ref, subdir: a.root, commitSha: input.commitSha, name: a.name, version: a.version, manifest, scope, createdBy: ctx.user.id })
    for (const s of a.skills) await writeSkill(tx, ctx, { install: { id, repoUrl, sha: input.commitSha, company: !!company, scope, origin }, s })
    for (const m of ready) await tx.insert(schema.connector).values({ id: m.id, orgId: ctx.orgId, kind: 'mcp', label: m.name, url: new URL(m.url).toString(), oauth: m.oauth, ownerUserId: company ? null : ctx.user.id, installId: id, scope, createdBy: ctx.user.id })
  }
  if (company) await adminWrite(ctx, { action: 'plugin.install', targetKind: 'plugin', targetId: id, detail: { name: a.name, commit: input.commitSha.slice(0, 7), skills: a.skills.length, mcp: ready.length } }, run)
  else await ctx.deps.systemDb.transaction(run)
  for (const m of ready.filter((x) => x.noAuth)) await connectNoAuth(ctx.deps, ctx.tenant, { id: m.id, url: m.url, label: m.name })
  await notify(ctx, !!company)
  return { id }
}

/** Bản cài còn dùng. view: của mình, hoặc của công ty khớp phạm vi (quản trị thấy mọi bản cài công ty). manage: của mình, hoặc của công ty khi là quản trị. Đồ cá nhân của người khác: NOT_FOUND kể cả quản trị. */
export async function lockInstall(ctx: Ctx, id: string, need: 'view' | 'manage'): Promise<Install> {
  const [i] = await ctx.deps.systemDb.select().from(schema.pluginInstall).where(and(eq(schema.pluginInstall.id, id), eq(schema.pluginInstall.orgId, ctx.orgId), isNull(schema.pluginInstall.archivedAt)))
  const admin = isAdminRole(ctx.role)
  if (!i || (i.ownerUserId !== null && i.ownerUserId !== ctx.user.id)) throw new ORPCError('NOT_FOUND', { message: MSG.notFound })
  if (i.ownerUserId === null && !admin && !(await inScopeForUser(ctx.deps.systemDb, { orgId: ctx.orgId, userId: ctx.user.id, scope: i.scope }))) throw new ORPCError('NOT_FOUND', { message: MSG.notFound })
  if (need === 'manage' && i.ownerUserId === null && !admin) throw new ORPCError('FORBIDDEN', { message: MSG.manage })
  return i
}

export async function pluginsList(ctx: Ctx) {
  const sys = ctx.deps.systemDb
  const rows = await sys.select().from(schema.pluginInstall).where(and(eq(schema.pluginInstall.orgId, ctx.orgId), isNull(schema.pluginInstall.archivedAt),
    or(isNull(schema.pluginInstall.ownerUserId), eq(schema.pluginInstall.ownerUserId, ctx.user.id)))).orderBy(schema.pluginInstall.createdAt)
  const out = []
  for (const i of rows) {
    if (i.ownerUserId === null && !isAdminRole(ctx.role) && !(await inScopeForUser(sys, { orgId: ctx.orgId, userId: ctx.user.id, scope: i.scope }))) continue
    const skills = await sys.select({ id: schema.skill.id }).from(schema.skill).where(and(eq(schema.skill.installId, i.id), isNull(schema.skill.archivedAt)))
    const sources = await sys.select({ id: schema.connector.id }).from(schema.connector).where(and(eq(schema.connector.installId, i.id), isNull(schema.connector.archivedAt)))
    out.push({ id: i.id, name: i.name, version: i.version, commitShort: i.commitSha.slice(0, 7), skills: skills.length, sources: sources.length, company: i.ownerUserId === null, mine: i.ownerUserId === ctx.user.id })
  }
  return out
}

export async function pluginsGet(ctx: Ctx, input: { id: string }) {
  const i = await lockInstall(ctx, input.id, 'view')
  const sys = ctx.deps.systemDb
  const skills = await sys.select({ id: schema.skill.id, name: schema.skill.name, description: schema.skill.description }).from(schema.skill).where(and(eq(schema.skill.installId, i.id), isNull(schema.skill.archivedAt))).orderBy(schema.skill.name)
  const sources = await sys.select({ connectorId: schema.connector.id, label: schema.connector.label, url: schema.connector.url }).from(schema.connector).where(and(eq(schema.connector.installId, i.id), isNull(schema.connector.archivedAt)))
  const mine = sources.length ? await sys.select({ connectorId: schema.connection.connectorId }).from(schema.connection).where(and(eq(schema.connection.userId, ctx.user.id), inArray(schema.connection.connectorId, sources.map((s) => s.connectorId)))) : []
  const [who] = await sys.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, i.createdBy))
  const req = schema.installPromotionRequest
  const [p] = await sys.select().from(req).where(and(eq(req.targetKind, 'plugin'), eq(req.targetId, i.id), eq(req.requestedBy, ctx.user.id))).orderBy(desc(req.createdAt)).limit(1)
  return {
    id: i.id, name: i.name, version: i.version, description: i.manifest.description, repoUrl: i.repoUrl, ref: i.ref, subdir: i.subdir, commitSha: i.commitSha,
    installerName: who?.name ?? '', createdAt: i.createdAt, company: i.ownerUserId === null,
    canManage: i.ownerUserId === ctx.user.id || (i.ownerUserId === null && isAdminRole(ctx.role)),
    scopeText: i.ownerUserId === null ? await scopeTextOf(sys, ctx.orgId, i.scope) : '',
    skills, sources: sources.map((s) => ({ ...s, connected: mine.some((m) => m.connectorId === s.connectorId) })), skipped: i.manifest.skipped,
    promotion: p && p.status !== 'approved' ? { status: p.status as 'pending' | 'rejected', reason: p.reason, decidedByName: null, decidedAt: p.decidedAt, createdAt: p.createdAt } : null,
  }
}

/** Khác biệt giữa bản cài và phân tích mới, theo đường dẫn và hash (R16). */
function diffOf(i: Install, a: Plugin) {
  const old = i.manifest.taken.filter((t): t is Extract<PluginTaken, { type: 'skill' }> => t.type === 'skill')
  const added = a.skills.filter((s) => !old.some((o) => o.path === s.path))
  const changed = a.skills.filter((s) => old.some((o) => o.path === s.path && o.hash !== s.hash))
  const removed = old.filter((o) => !a.skills.some((s) => s.path === o.path))
  return { added, changed, removed }
}
/** MCP mới hay đổi địa chỉ (tên hay địa chỉ chưa có trong bản cài). */
function newMcpOf(i: Install, a: Plugin): PluginMcp[] {
  const oldMcp = i.manifest.taken.filter((t): t is Extract<PluginTaken, { type: 'mcp' }> => t.type === 'mcp')
  return a.mcp.filter((m) => !oldMcp.some((o) => o.name === m.name && o.url === m.url))
}
/** Đồ cá nhân khi công ty tắt tự cài: chỉ cho bản mới đổi hay bỏ, không cho thêm skill hay MCP (tên MCP chưa có) vì thêm là cài mới. */
async function assertUpdateAllowed(ctx: Ctx, i: Install, a: Plugin, d: ReturnType<typeof diffOf>): Promise<void> {
  if (i.ownerUserId === null) return
  const oldNames = new Set(i.manifest.taken.filter((t) => t.type === 'mcp').map((t) => t.name))
  if (!d.added.length && !a.mcp.some((m) => !oldNames.has(m.name))) return
  if (!(await canInstall(ctx))) throw new ORPCError('FORBIDDEN', { message: MSG.updateOff })
}

export async function pluginsCheck(ctx: Ctx, input: { id: string }) {
  const i = await lockInstall(ctx, input.id, 'manage')
  const r = refOf(i.repoUrl)
  const { sha } = await commitOf(ctx, { ...r, ref: i.ref, sha: /^[0-9a-f]{40}$/.test(i.ref) ? i.ref : null })
  if (sha === i.commitSha) return { upToDate: true as const }
  const a = await fetchAnalysis(ctx, r, sha, i.subdir, null, await takenNames(ctx, i.ownerUserId === null, i.id))
  if (a.kind !== 'plugin') throw bad(MSG.notPlugin)
  const d = diffOf(i, a)
  await assertUpdateAllowed(ctx, i, a, d)
  return { upToDate: false as const, commitSha: sha, version: a.version, added: d.added.map((s) => s.name), changed: d.changed.map((s) => s.name), removed: d.removed.map((s) => s.name) }
}

/** Áp bản mới đã kiểm trong một giao dịch: thêm, sửa (có bản cũ), lưu trữ và gỡ gán skill bị bỏ; MCP đổi địa chỉ thì thay nguồn (R16). */
export async function pluginsUpdate(ctx: Ctx, input: { id: string; commitSha: string }) {
  const i = await lockInstall(ctx, input.id, 'manage')
  const company = i.ownerUserId === null
  const r = refOf(i.repoUrl)
  // Không tin commitSha của client: codeload phục vụ cả commit của fork. Server phân giải lại commit mới nhất của ref đã lưu, client chỉ được xác nhận đúng giá trị đó.
  const { sha: latest } = await commitOf(ctx, { ...r, ref: i.ref, sha: /^[0-9a-f]{40}$/.test(i.ref) ? i.ref : null })
  if (input.commitSha !== latest) throw new ORPCError('CONFLICT', { message: MSG.newer })
  const a = await fetchAnalysis(ctx, r, latest, i.subdir, null, await takenNames(ctx, company, i.id))
  if (a.kind !== 'plugin') throw bad(MSG.notPlugin)
  const d = diffOf(i, a)
  const oldMcp = i.manifest.taken.filter((t): t is Extract<PluginTaken, { type: 'mcp' }> => t.type === 'mcp')
  await assertUpdateAllowed(ctx, i, a, d)
  const newMcp = newMcpOf(i, a)
  const goneMcp = oldMcp.filter((o) => !a.mcp.some((m) => m.name === o.name && m.url === o.url))
  const { ready, failed } = await prepareMcp(ctx, newMcp)
  const keptMcp = a.mcp.filter((m) => oldMcp.some((o) => o.name === m.name && o.url === m.url))
  const manifest: PluginManifest = { description: a.description, taken: takenOf(a, [...keptMcp, ...ready]), skipped: [...a.skipped, ...failed] }
  const origin = company ? null : await originSpace(ctx)
  const botIds = new Set<string>()
  const changedSkillIds: string[] = []
  const run = async (tx: Tx) => {
    changedSkillIds.length = 0
    const [cur] = await tx.select().from(schema.pluginInstall).where(eq(schema.pluginInstall.id, i.id)).for('update')
    // Bản cài vừa đổi chủ (vd. vừa được duyệt lên công ty) cũng là đổi giữa chừng: không ghi skill cá nhân vào bản cài công ty.
    if (!cur || cur.archivedAt || cur.ownerUserId !== i.ownerUserId) throw new ORPCError('CONFLICT', { message: MSG.moved })
    if (cur.commitSha !== i.commitSha) throw new ORPCError('CONFLICT', { message: MSG.changed })
    const rows = await tx.select().from(schema.skill).where(and(eq(schema.skill.installId, i.id), isNull(schema.skill.archivedAt)))
    const byPath = (path: string) => rows.find((x) => x.sourceUrl?.endsWith(`/${path}`))
    for (const s of d.added) await writeSkill(tx, ctx, { install: { id: i.id, repoUrl: i.repoUrl, sha: input.commitSha, company, scope: i.scope, origin }, s })
    for (const s of d.changed) {
      const row = byPath(s.path)
      if (row) {
        await saveSkill(tx, ctx.deps.env.masterKey, { id: row.id, spaceId: row.spaceId, ownerUserId: row.ownerUserId, name: row.name, description: s.description, body: s.body, source: 'plugin', sourceUrl: `${i.repoUrl}/blob/${input.commitSha}/${s.path}` })
        changedSkillIds.push(row.id)
      }
    }
    // Skill không đổi nội dung vẫn trỏ về commit mới (liên kết nguồn).
    for (const s of a.skills) {
      if (d.changed.includes(s) || d.added.includes(s)) continue
      const row = byPath(s.path)
      if (row) await tx.update(schema.skill).set({ sourceUrl: `${i.repoUrl}/blob/${input.commitSha}/${s.path}` }).where(eq(schema.skill.id, row.id))
    }
    for (const o of d.removed) {
      const row = byPath(o.path)
      if (!row) continue
      await tx.update(schema.skill).set({ archivedAt: new Date() }).where(eq(schema.skill.id, row.id))
      for (const b of await tx.delete(schema.skillBot).where(eq(schema.skillBot.skillId, row.id)).returning({ botId: schema.skillBot.botId })) botIds.add(b.botId)
    }
    for (const o of goneMcp) {
      const [cn] = await tx.update(schema.connector).set({ archivedAt: new Date() }).where(and(eq(schema.connector.installId, i.id), eq(schema.connector.label, o.name), isNull(schema.connector.archivedAt))).returning({ id: schema.connector.id })
      if (!cn) continue
      for (const b of await tx.delete(schema.botConnection).where(eq(schema.botConnection.connectorId, cn.id)).returning({ botId: schema.botConnection.botId })) botIds.add(b.botId)
      // Không để lại token của nguồn đã bỏ.
      await tx.delete(schema.connection).where(eq(schema.connection.connectorId, cn.id))
    }
    for (const m of ready) await tx.insert(schema.connector).values({ id: m.id, orgId: ctx.orgId, kind: 'mcp', label: m.name, url: new URL(m.url).toString(), oauth: m.oauth, ownerUserId: i.ownerUserId, installId: i.id, scope: i.scope, createdBy: ctx.user.id })
    await tx.update(schema.pluginInstall).set({ commitSha: input.commitSha, version: a.version, manifest, updatedAt: new Date() }).where(eq(schema.pluginInstall.id, i.id))
  }
  if (company) await adminWrite(ctx, { action: 'plugin.update', targetKind: 'plugin', targetId: i.id, detail: { name: i.name, from: i.commitSha.slice(0, 7), to: input.commitSha.slice(0, 7), added: d.added.length, changed: d.changed.length, removed: d.removed.length } }, run)
  else await ctx.deps.systemDb.transaction(run)
  for (const m of ready.filter((x) => x.noAuth)) await connectNoAuth(ctx.deps, ctx.tenant, { id: m.id, url: m.url, label: m.name })
  await versionedSkill(ctx, changedSkillIds, [...botIds])
  await notify(ctx, company, [...botIds])
  return { ok: true as const }
}

export async function pluginsUninstall(ctx: Ctx, input: { id: string }) {
  const i = await lockInstall(ctx, input.id, 'manage')
  const company = i.ownerUserId === null
  const run = async (tx: Tx) => {
    const [cur] = await tx.select({ ownerUserId: schema.pluginInstall.ownerUserId, archivedAt: schema.pluginInstall.archivedAt }).from(schema.pluginInstall).where(eq(schema.pluginInstall.id, i.id)).for('update')
    if (!cur || cur.archivedAt || cur.ownerUserId !== i.ownerUserId) throw new ORPCError('CONFLICT', { message: MSG.moved })
    return archivePluginInstall(tx, { installId: i.id })
  }
  const r = company ? await adminWrite(ctx, { action: 'plugin.uninstall', targetKind: 'plugin', targetId: i.id, detail: { name: i.name } }, run) : await ctx.deps.systemDb.transaction(run)
  await versionedSkill(ctx, [], r.botIds)
  await notify(ctx, company, r.botIds)
  return { ok: true as const }
}

/** Nhân bản để sửa: skill cá nhân manual, install_id null, cùng thân (E2). Đọc thân qua tenant; skill cá nhân của người khác (cùng space) vẫn NOT_FOUND. */
export async function pluginsCloneSkill(ctx: Ctx, input: { skillId: string }) {
  const s = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => readSkill(tx, ctx.deps.env.masterKey, { id: input.skillId }))
  const [row] = s ? await ctx.deps.systemDb.select({ installId: schema.skill.installId, ownerKind: schema.skill.ownerKind, ownerUserId: schema.skill.ownerUserId }).from(schema.skill).where(eq(schema.skill.id, s.id)) : []
  if (!s || !row?.installId || s.archivedAt || (row.ownerKind === 'user' && row.ownerUserId !== ctx.user.id)) throw new ORPCError('NOT_FOUND', { message: MSG.notSkill })
  const origin = await originSpace(ctx)
  const out = await ctx.deps.systemDb.transaction(async (tx) => {
    const name = await freeCloneName(tx, { ownerUserId: ctx.user.id, base: s.name })
    const r = await saveSkill(tx, ctx.deps.env.masterKey, { spaceId: origin, ownerUserId: ctx.user.id, name, description: s.description, body: s.body, source: 'manual', scope: { allSpaces: true, spaceIds: [] } })
    return { id: r.id, name }
  })
  await notify(ctx, false)
  return out
}
