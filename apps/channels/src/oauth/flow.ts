import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, eq, gt, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm'
import { CARE, REPLY_WINDOW, type OAuthConnectResultT, type OAuthPageT, type OAuthPopupResult } from '@aris/contracts/channels'
import { open, schema, seal, sealChannelCredential, type ChannelCredential, type ChannelRow } from '@aris/db'
import { connectRefused } from '../access.ts'
import type { Deps } from '../deps.ts'
import { InternalError, isUnique } from '../internal.ts'
import { channelByRef, loadChannel } from '../store.ts'
import { lockZaloOa } from '../zalo-oa/tokens.ts'
import { MetaError, metaDialogUrl, metaGraph, type MetaPageInfo } from './meta.ts'
import { ZaloError, zaloExchange, zaloOaInfo, zaloPermissionUrl } from './zalo.ts'

// Nối bằng đăng nhập (GĐ 6E2). Không bao giờ log code, state, token, secret; lỗi chỉ mang câu tiếng Việt dựng sẵn.
type Provider = 'meta' | 'zalo'
type OAuthRow = typeof schema.channelOAuth.$inferSelect
type Done = Exclude<OAuthPopupResult, { status: 'error' }>
type MetaKind = 'messenger' | 'instagram'
const TTL_MS = 10 * 60_000
/** state 32 byte ngẫu nhiên; DB chỉ giữ SHA-256 (tra bằng băm qua chỉ mục duy nhất, không so chuỗi bí mật trong mã). */
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const rnd = (n: number) => randomBytes(n).toString('base64url')
const aad = (id: string, what: 'verifier' | 'pages') => `channel_oauth:${id}:${what}`
const O = schema.channelOAuth
export const ELSEWHERE = { page: 'Page này đã nối với aris ở nơi khác.', oa: 'OA này đã nối với aris ở nơi khác.' } as const
const SAME_ORG_DUP = 'Kênh này đã được nối ở aris'
const NOT_APPROVED = 'App aris chưa được Meta duyệt cho Page này'
const BAD_STATE = 'Liên kết đăng nhập không hợp lệ hoặc đã hết hạn. Bấm Nối lại.'

/** Người nối không còn ở công ty/space, hay bot không còn dùng được: báo câu cụ thể (NOT_FOUND mang câu đi nguyên về web). */
async function refuseIf(d: Deps, p: { orgId: string; spaceId: string; userId: string; botId?: string | null }): Promise<void> {
  const why = await connectRefused(d, p)
  if (why) throw new InternalError('NOT_FOUND', why)
}

export const oauthRedirect = (d: Deps, p: Provider) => `${d.env.baseUrl}/api/channels/oauth/${p}/callback`
export const oauthProviders = (d: Deps) => ({ meta: !!d.meta, zalo: !!d.zaloOa })

/** API đã kiểm quyền (bot dùng được hoặc người nối kênh). Dọn lượt hết hạn và lượt cũ của chính người này với nhà cung cấp này. */
export async function oauthStart(d: Deps, p: { provider: Provider; userId: string; orgId: string; spaceId: string; botId?: string; channelId?: string }): Promise<{ url: string }> {
  if (p.provider === 'meta' ? !d.meta : !d.zaloOa) throw new InternalError('NOT_CONFIGURED', 'Chưa cấu hình')
  if (!p.botId === !p.channelId) throw new InternalError('BAD_REQUEST', 'Cần bot (nối mới) hoặc kênh (nối lại)')
  await d.sys.delete(O).where(or(lt(O.expiresAt, d.now()), and(eq(O.userId, p.userId), eq(O.provider, p.provider))))
  const state = rnd(32), id = randomUUID(), verifier = p.provider === 'zalo' ? rnd(32) : null
  await d.sys.insert(O).values({ id, stateHash: hash(state), provider: p.provider, userId: p.userId, orgId: p.orgId, spaceId: p.spaceId, botId: p.botId ?? null, channelId: p.channelId ?? null,
    codeVerifier: verifier ? seal(d.master, verifier, aad(id, 'verifier')) : null, expiresAt: new Date(d.now().getTime() + TTL_MS) })
  if (p.provider === 'meta') return { url: metaDialogUrl(d.meta!, { redirectUri: oauthRedirect(d, 'meta'), state }) }
  return { url: zaloPermissionUrl(d.zaloOa!, { redirectUri: oauthRedirect(d, 'zalo'), state, challenge: createHash('sha256').update(verifier!).digest('base64url') }) }
}

/**
 * Dùng một lần: đánh dấu used_at nguyên tử (đúng người, đúng nhà cung cấp, chưa dùng, chưa hết hạn). Sai người không đốt lượt của người khác.
 * Không có code: người dùng huỷ. Lỗi giữa chừng: xoá lượt (bấm Nối lại để bắt đầu lại).
 */
export async function oauthCallback(d: Deps, p: { provider: Provider; userId: string; state: string; code?: string }): Promise<Done> {
  if (p.provider === 'meta' ? !d.meta : !d.zaloOa) throw new InternalError('NOT_CONFIGURED', 'Chưa cấu hình')
  const [row] = await d.sys.update(O).set({ usedAt: d.now() })
    .where(and(eq(O.stateHash, hash(p.state)), eq(O.provider, p.provider), eq(O.userId, p.userId), isNull(O.usedAt), gt(O.expiresAt, d.now()))).returning()
  if (!row) throw new InternalError('BAD_STATE', BAD_STATE)
  if (!p.code) { await d.sys.delete(O).where(eq(O.id, row.id)); return { status: 'cancelled' } }
  try {
    return p.provider === 'meta' ? await metaCallback(d, row, p.code) : await zaloCallback(d, row, p.code)
  } catch (e) { await d.sys.delete(O).where(eq(O.id, row.id)).catch(() => {}); throw e }
}

const upstream = (who: 'Facebook' | 'Zalo') => new InternalError('UPSTREAM', `Chưa gọi được ${who}, thử lại sau`)

async function metaCallback(d: Deps, row: OAuthRow, code: string): Promise<Done> {
  const g = metaGraph(d.meta!)
  let pages: MetaPageInfo[]
  try {
    // Token người (ngắn và dài hạn) chỉ nằm trong biến cục bộ này, không lưu: chỉ giữ token Page (mã hoá) tới khi nối xong.
    const long = await g.longLived(await g.exchange(code, oauthRedirect(d, 'meta')))
    // Chỉ Page có quyền nhắn tin.
    pages = (await g.pages(long)).filter((x) => x.tasks.includes('MESSAGING') || x.tasks.includes('MANAGE'))
  } catch (e) { if (e instanceof MetaError) throw upstream('Facebook'); throw e }
  if (!pages.length) throw new InternalError('NO_PAGES', 'Tài khoản này không quản trị Page nào')
  if (row.channelId) return metaReconnect(d, row, pages)
  await d.sys.update(O).set({ pages: seal(d.master, JSON.stringify(pages), aad(row.id, 'pages')) }).where(eq(O.id, row.id))
  return { status: 'pages', oauthId: row.id }
}

const subscribeError = (e: unknown) => (e instanceof MetaError && (e.code === 200 || e.code === 10) ? NOT_APPROVED : 'Chưa gọi được Facebook, thử lại sau')

/** Nối lại: chỉ người nối, cùng công ty, đúng Page/Instagram của kênh; lấy token Page mới, đăng ký nhận tin lại. */
async function metaReconnect(d: Deps, row: OAuthRow, pages: MetaPageInfo[]): Promise<Done> {
  await d.sys.delete(O).where(eq(O.id, row.id))
  const ch = await loadChannel(d.sys, row.channelId!)
  if (!ch || (ch.kind !== 'messenger' && ch.kind !== 'instagram') || ch.ownerId !== row.userId || ch.orgId !== row.orgId) throw new InternalError('NOT_FOUND', 'Không có kênh này')
  await refuseIf(d, { orgId: ch.orgId, spaceId: ch.spaceId, userId: row.userId })
  const pg = pages.find((x) => (ch.kind === 'messenger' ? x.id : x.ig?.id) === ch.externalRef)
  if (!pg) throw new InternalError('OTHER_PAGE', 'Tài khoản này không quản trị Page này')
  try { await metaGraph(d.meta!).subscribe(pg.id, pg.token) } catch (e) { throw new InternalError('APP_REJECTED', subscribeError(e)) }
  // Messenger và Instagram của cùng Page dùng chung token Page: nối lại một kênh thì ghi token mới cho cả kênh kia (cùng công ty, cùng người nối;
  // kênh của người khác để người đó tự Nối lại: token Page gắn với tài khoản Facebook của người nối).
  // Kênh kia đang "Mất kết nối" vì token (auth) thì cũng về connected; mất kết nối vì lý do khác thì giữ.
  const C = schema.channel
  const ig = pg.ig
  await d.sys.transaction(async (tx) => {
    const sibs = await tx.select({ id: C.id, kind: C.kind, statusDetail: C.statusDetail }).from(C)
      .where(and(eq(C.orgId, ch.orgId), eq(C.ownerId, ch.ownerId), or(and(eq(C.kind, 'messenger'), eq(C.externalRef, pg.id)), ...(ig ? [and(eq(C.kind, 'instagram'), eq(C.externalRef, ig.id))] : []))))
    for (const x of sibs) {
      const cred: ChannelCredential = x.kind === 'messenger' ? { kind: 'messenger', pageId: pg.id, pageToken: pg.token } : { kind: 'instagram', pageId: pg.id, igUserId: ig!.id, pageToken: pg.token }
      const revive = x.id === ch.id || x.statusDetail === 'auth'
      await tx.update(C).set({ credential: sealChannelCredential(d.master, x.id, cred), ...(revive ? { status: 'connected', statusDetail: null } : {}) }).where(eq(C.id, x.id))
    }
  })
  return { status: 'connected', channelId: ch.id, name: ch.name }
}

/** Lượt Meta đã qua callback của chính người này, còn hạn, có danh sách Page. */
const pendingWhere = (d: Deps, p: { oauthId: string; userId: string }) =>
  and(eq(O.id, p.oauthId), eq(O.userId, p.userId), eq(O.provider, 'meta'), isNotNull(O.usedAt), isNotNull(O.pages), isNull(O.channelId), gt(O.expiresAt, d.now()))
const openPages = (d: Deps, row: OAuthRow) => JSON.parse(open(d.master, row.pages!, aad(row.id, 'pages'))) as MetaPageInfo[]

/** Danh sách cho hộp chọn Page: không có token. "connected": đã nối ở công ty này (hiện xám "Đã nối"). */
export async function oauthPages(d: Deps, p: { oauthId: string; userId: string }): Promise<OAuthPageT[]> {
  const [row] = await d.sys.select().from(O).where(pendingWhere(d, p))
  if (!row) throw new InternalError('BAD_STATE', BAD_STATE)
  const pages = openPages(d, row)
  const C = schema.channel
  const refs = pages.flatMap((x) => [x.id, ...(x.ig ? [x.ig.id] : [])])
  const taken = await d.sys.select({ kind: C.kind, ref: C.externalRef }).from(C).where(and(eq(C.orgId, row.orgId), inArray(C.kind, ['messenger', 'instagram']), inArray(C.externalRef, refs)))
  const has = (kind: string, ref: string) => taken.some((t) => t.kind === kind && t.ref === ref)
  return pages.map((x) => ({ pageId: x.id, name: x.name, connected: has('messenger', x.id), instagram: x.ig ? { id: x.ig.id, username: x.ig.username, connected: has('instagram', x.ig.id) } : null }))
}

/** Đã có kênh (kind, ref): cùng công ty thì câu chung, công ty khác thì câu "ở nơi khác" (không nói nơi nào). null: chưa có. */
async function dupMessage(d: Deps, kind: MetaKind | 'zalo_oa', ref: string, orgId: string): Promise<string | null> {
  const [x] = await d.sys.select({ orgId: schema.channel.orgId }).from(schema.channel).where(and(eq(schema.channel.kind, kind), eq(schema.channel.externalRef, ref)))
  if (!x) return null
  if (x.orgId === orgId) return SAME_ORG_DUP
  return kind === 'zalo_oa' ? ELSEWHERE.oa : ELSEWHERE.page
}

async function addChannel(d: Deps, row: OAuthRow, c: { kind: MetaKind | 'zalo_oa'; ref: string; name: string; cred: ChannelCredential; refreshExpiresAt?: Date }): Promise<{ id: string } | { message: string }> {
  if (!row.botId) throw new InternalError('BAD_REQUEST', 'Thiếu bot')
  const id = randomUUID()
  try {
    await d.sys.insert(schema.channel).values({ id, orgId: row.orgId, spaceId: row.spaceId, ownerId: row.userId, kind: c.kind, name: c.name.slice(0, 200), defaultBotId: row.botId, autoReplyStrangers: true, hoursFrom: CARE.defaultFrom, hoursTo: CARE.defaultTo,
      credential: sealChannelCredential(d.master, id, c.cred), externalRef: c.ref, status: 'connected', refreshExpiresAt: c.refreshExpiresAt ?? null })
    return { id }
  } catch (e) {
    // Hai lần nối cùng lúc: chỉ mục duy nhất (kind, external_ref) chặn lần sau.
    if (!isUnique(e)) throw e
    return { message: (await dupMessage(d, c.kind, c.ref, row.orgId)) ?? SAME_ORG_DUP }
  }
}

/**
 * "Nối các kênh đã chọn". Lượt được nhận nguyên tử (xoá-trả về) trước khi làm: hai lần bấm cùng lúc chỉ một lần chạy; token Page tạm không còn trong DB sau đó.
 * Chỉ Page có trong danh sách đã lưu (token không bao giờ lấy từ request). Mỗi Page đăng ký nhận tin một lần (gồm Instagram gắn Page), rồi tạo kênh.
 */
export async function oauthConnect(d: Deps, p: { oauthId: string; userId: string; pages: string[]; instagram: string[] }): Promise<OAuthConnectResultT> {
  if (!d.meta) throw new InternalError('NOT_CONFIGURED', 'Chưa cấu hình')
  const [row] = await d.sys.delete(O).where(pendingWhere(d, p)).returning()
  if (!row) throw new InternalError('BAD_STATE', BAD_STATE)
  await refuseIf(d, { orgId: row.orgId, spaceId: row.spaceId, userId: row.userId, botId: row.botId })
  const pages = openPages(d, row)
  const g = metaGraph(d.meta)
  const out: OAuthConnectResultT = { channelIds: [], failed: [] }
  for (const pg of pages) {
    const want: Array<{ kind: MetaKind; ref: string; name: string; cred: ChannelCredential }> = []
    if (p.pages.includes(pg.id)) want.push({ kind: 'messenger', ref: pg.id, name: pg.name, cred: { kind: 'messenger', pageId: pg.id, pageToken: pg.token } })
    if (pg.ig && p.instagram.includes(pg.ig.id)) {
      want.push({ kind: 'instagram', ref: pg.ig.id, name: pg.ig.username ? `@${pg.ig.username}` : pg.name, cred: { kind: 'instagram', pageId: pg.id, igUserId: pg.ig.id, pageToken: pg.token } })
    }
    // Đã nối (ở đây hay nơi khác): báo ngay, không gọi Graph cho mục đó.
    const todo: typeof want = []
    for (const w of want) { const m = await dupMessage(d, w.kind, w.ref, row.orgId); if (m) out.failed.push({ ref: w.ref, message: m }); else todo.push(w) }
    if (!todo.length) continue
    try { await g.subscribe(pg.id, pg.token) } catch (e) { out.failed.push({ ref: pg.id, message: subscribeError(e) }); continue }
    for (const w of todo) {
      const r = await addChannel(d, row, w)
      if ('id' in r) out.channelIds.push(r.id); else out.failed.push({ ref: w.ref, message: r.message })
    }
  }
  return out
}

async function zaloCallback(d: Deps, row: OAuthRow, code: string): Promise<Done> {
  const z = d.zaloOa!
  await d.sys.delete(O).where(eq(O.id, row.id))
  if (!row.codeVerifier) throw new InternalError('BAD_STATE', BAD_STATE)
  // Kiểm quyền trước khi đổi mã (không lấy cặp mã nào khi người nối không còn quyền).
  let target: ChannelRow | null = null
  if (row.channelId) {
    target = await loadChannel(d.sys, row.channelId)
    if (!target || target.kind !== 'zalo_oa' || target.ownerId !== row.userId || target.orgId !== row.orgId) throw new InternalError('NOT_FOUND', 'Không có kênh này')
    await refuseIf(d, { orgId: target.orgId, spaceId: target.spaceId, userId: row.userId })
  } else {
    await refuseIf(d, { orgId: row.orgId, spaceId: row.spaceId, userId: row.userId, botId: row.botId })
  }
  let cred: Extract<ChannelCredential, { kind: 'zalo_oa' }>, name: string
  try {
    const tok = await zaloExchange(z, { code, verifier: open(d.master, row.codeVerifier, aad(row.id, 'verifier')), now: d.now() })
    const info = await zaloOaInfo(z, tok.accessToken)
    cred = { kind: 'zalo_oa', oaId: info.oaId, accessToken: tok.accessToken, refreshToken: tok.refreshToken, accessExpiresAt: tok.accessExpiresAt.toISOString() }
    name = info.name
  } catch (e) { if (e instanceof ZaloError) throw upstream('Zalo'); throw e }
  // Hạn mã làm mới đặt lúc nối/nối lại (Zalo không trả hạn); làm mới định kỳ không dời mốc này.
  const refreshExpiresAt = new Date(d.now().getTime() + REPLY_WINDOW.zaloRefreshTtlMs)
  if (target) {
    if (target.externalRef !== cred.oaId) throw new InternalError('OTHER_BOT', 'Đây là OA khác với kênh này')
  } else {
    // Bấm "Nối Zalo OA" bằng OA chính người này đã nối ở công ty này: coi như nối lại kênh đó (Zalo đã cấp cặp mã mới, không bỏ phí).
    // Người khác hay công ty khác: báo trùng như cũ (addChannel).
    const same = await channelByRef(d.sys, 'zalo_oa', cred.oaId)
    if (same && same.orgId === row.orgId && same.ownerId === row.userId) {
      if (same.spaceId !== row.spaceId) await refuseIf(d, { orgId: same.orgId, spaceId: same.spaceId, userId: row.userId })
      target = same
    }
  }
  if (target) return zaloRewrite(d, target, row.userId, cred, name, refreshExpiresAt)
  const r = await addChannel(d, row, { kind: 'zalo_oa', ref: cred.oaId, name, cred, refreshExpiresAt })
  if ('message' in r) throw new InternalError('DUPLICATE', r.message)
  return { status: 'connected', channelId: r.id, name }
}

/**
 * Ghi cặp mã mới vào kênh Zalo OA đã có, giữ khoá làm mới mã của kênh (ZaloOaTokens) tới khi ghi xong: không ghi đè lẫn nhau với một lượt làm mới đang chạy.
 * Điều kiện đọc lại trong khoá: kênh còn, vẫn của người này, cùng công ty, đúng OA. Nối lại sau "Mất kết nối": lấy bù tin 24 giờ.
 */
async function zaloRewrite(d: Deps, ch: ChannelRow, userId: string, cred: Extract<ChannelCredential, { kind: 'zalo_oa' }>, name: string, refreshExpiresAt: Date): Promise<Done> {
  const C = schema.channel
  const wasDown = await d.sys.transaction(async (tx) => {
    await lockZaloOa(tx, ch.id)
    const [cur] = await tx.select({ status: C.status }).from(C)
      .where(and(eq(C.id, ch.id), eq(C.kind, 'zalo_oa'), eq(C.ownerId, userId), eq(C.orgId, ch.orgId), eq(C.externalRef, cred.oaId)))
    if (!cur) return null
    await tx.update(C).set({ credential: sealChannelCredential(d.master, ch.id, cred), status: 'connected', statusDetail: null, name, refreshExpiresAt, refreshNoticedAt: null }).where(eq(C.id, ch.id))
    return cur.status !== 'connected'
  })
  if (wasDown === null) throw new InternalError('NOT_FOUND', 'Không có kênh này')
  if (wasDown) d.catchUpZaloOa?.(ch.id)
  return { status: 'connected', channelId: ch.id, name }
}
