export interface RuntimeClient {
  /** `queue`: lượt đã tạo ở trạng thái `waiting`, runtime gửi khi phiên rảnh (không lái, không huỷ thẻ đang chờ). */
  prompt(p: { botId: string; runId: string; text: string; mode: 'followup' | 'steer' | 'queue'; files?: Array<{ id: string; name: string }> }): Promise<void>
  /**
   * `stop`: người dùng bấm Dừng, dừng cả subagent. Trả số con còn sống lúc dừng và số thẻ mồ côi vừa đổi thành lỗi.
   * `all`: phạm vi cả bot (lưu trữ, xoá bot), khoá `<bot>` dừng mọi phiên riêng của mọi người. Không có thì chỉ dừng đúng phiên của khoá.
   * `runIds`: mốc của lần Dừng, chỉ dừng các lượt này; lượt tạo sau lúc bấm không bị huỷ theo. Không có thì dừng mọi lượt đang có.
   */
  cancel(botId: string, o?: { stop?: boolean; all?: boolean; runIds?: string[] }): Promise<{ liveSubagents: number; failedStale: number }>
  /** NC5: người bấm "Đổi AI" ở lượt `runId` đang chờ token đầu. `skipped` là có lời gọi đang chờ để đổi. */
  skipModel(runId: string): Promise<{ skipped: boolean }>
  botUpdated(botId: string): Promise<void>
  /** GĐ 3 đợt 4: xoá hẳn một cuộc trò chuyện mật (đã kiểm người gọi là chủ cuộc). `busy`: còn lượt chưa dừng được. */
  sealedPurge(threadId: string): Promise<{ result: 'deleted' | 'busy' | 'not_found' | 'fresh' }>
  /** Tắt quản lý bot con: huỷ các thẻ duyệt tool fleet đang chờ của bot. Việc đã duyệt thì tự chạy hết. */
  fleetOff(botId: string): Promise<void>
  /** Có spaceId thì chỉ khởi động lại runner của space đó (nhà cung cấp riêng). */
  modelsChanged(orgId: string, spaceId?: string): Promise<void>
  /** Model phụ của tổ chức đổi: runtime đẩy cấu hình mới cho các phiên đang mở, không tắt runner. */
  helperChanged(orgId: string): Promise<void>
  /** Gói đã dùng hết (≥100%): credential nghỉ tới `until` (ms) cho cả tổ chức; runtime ghi bảng model_rest và đẩy xuống runner. */
  modelRest(orgId: string, credentialId: string, until: number): Promise<void>
  /** Kiểm tra lại nhà cung cấp thành công (hay đăng nhập lại): xoá nghỉ của nó trong bảng và ở mọi runner của tổ chức. */
  modelChecked(orgId: string, credentialId: string): Promise<void>
  /** Memory hoặc open work đổi từ API: runner bỏ cache để lượt sau đọc lại. */
  memoryChanged(spaceId: string, botId?: string): Promise<void>
  /** Kho skill của space đổi (vd. chủ skill rời space): runner làm mới danh mục skill. */
  skillsChanged(spaceId: string): Promise<void>
  /** Module của công ty (hoặc của một bot) đổi: runtime làm mới bộ hiệu lực. */
  modulesChanged(orgId: string, botId?: string): Promise<void>
  /** Route nội bộ `/internal/computer/<op>` của runtime; lỗi ném RuntimeError có code của máy. */
  computer<T = unknown>(op: string, body: unknown): Promise<T>
  /** Route nội bộ `/internal/skills<path>` của runtime (kho skill). */
  skills<T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T>
  /** Route nội bộ khác của runtime (`approvals/answer`, `human/answer`); lỗi ném RuntimeError. `timeoutMs`: quá hạn thì ném lỗi (mặc định không hạn). */
  internal<T = unknown>(path: string, body: unknown, o?: { timeoutMs?: number }): Promise<T>
  /** Sự kiện ngoài đã xác minh kích hoạt routine; lỗi ném RuntimeError (NOT_FOUND, BACKOFF). */
  fireRoutine(p: { routineId: string; trigger: 'webhook' | 'github' | 'table_row'; payload: string }): Promise<{ routineRunId: string; runId: string }>
  /** NC19: route nội bộ `/internal/workflows/<op>` của runtime (chạy, huỷ, chạy lại, thử bước, link, duyệt); lỗi ném RuntimeError (NOT_FOUND, INVALID, LIMIT, CONFLICT). */
  workflows(op: 'start' | 'cancel' | 'retry' | 'skip' | 'test' | 'test-step' | 'link' | 'approval' | 'retry-needs-config' | 'retry-consent' | 'approvers-gone', body: unknown): Promise<unknown>
  /** Chạy thử routine ngay; lỗi ném RuntimeError (NOT_FOUND). */
  runRoutine(p: { routineId: string; by: string }): Promise<{ routineRunId: string }>
  /** Vừa nối xong (OAuth): runtime nạp danh sách thao tác và mở lại lượt đang chờ kết nối này. Gọi best-effort. */
  connectorsConnected(connectionId: string): Promise<void>
  /** Làm mới bản lưu danh sách thao tác của kết nối. */
  connectorsRefresh(connectionId: string): Promise<void>
  /** Kết nối hay nguồn vừa bị gỡ: runtime làm mới dòng kết nối trong persona của các bot liên quan. Không có userId thì cả tổ chức. Gọi best-effort. */
  connectorsChanged(p: { orgId: string; userId?: string; botIds?: string[]; /** Chỉ các bot trong botIds (đổi kết nối dùng chung của một bot), không thêm bot của người hay cả tổ chức. */ only?: boolean }): Promise<void>
  /** Người của thẻ "Nối …" không nối: runtime chỉ nhận đúng người của thẻ (403), thẻ không còn chờ là 404. */
  connectorsDecline(p: { cardId: string; userId: string }): Promise<void>
  /** NC6: thử tìm trong các bộ tài liệu (trang Kho), không ghi nhật ký tìm. */
  kbSearch(p: { orgId: string; collectionIds: string[]; query: string; limit?: number; /** Người thử: runtime ghi sổ dùng embedding cho người này. */ userId?: string; spaceId?: string; filter?: { titleLike?: string[]; updatedAfter?: string } }): Promise<{ hits: unknown[]; reranked: boolean | null }>
  /** NC6: gọi thử model embedding của khoá công ty (chỉ khoá API, không phải khoá gói). Không bao giờ trả khoá. */
  kbProbe(p: { orgId: string; credentialId: string; model: string }): Promise<{ ok: true; dims: number; ms: number } | { ok: false; message: string }>
  /** NC6d: "Gom ngay" lỗ hổng tri thức của một space; trả số dòng log đã gom. Có thể chờ một lượt gom toàn cục đang chạy nên có hạn chờ (quá hạn ném lỗi TimeoutError). */
  kbGapGroup(p: { orgId: string; spaceId: string }): Promise<number>
  /** NC6c: thử một đồng bộ (đếm mục, chuẩn hoá cấu hình) trước khi lưu. */
  kbSyncProbe(p: { orgId: string; kind: string; link?: string; config?: unknown; connectionId?: string | null; token?: string | null }): Promise<{ ok: true; title: string; count: number; skipped: number; failed: number; note?: string; config: Record<string, unknown> } | { ok: false; message: string }>
  /** NC17: mở phiên mới cho phiên chat riêng. Runtime trả 409 khi bận. */
  newSession(session: string): Promise<void>
  /** Mở sẵn runner và phiên; runtime trả ngay, chạy nền. */
  prewarm(session: string): Promise<void>
  /** NC23a: rẽ nhánh từ một tin của bot. BUSY khi phiên còn lượt chạy. */
  fork(session: string, p: { messageId: string }): Promise<void>
  /** NC23b: hỏi ngang. Runtime trả 202 ngay; kết quả ghi qua DB và báo `side:<chatId>`. */
  sideAsk(session: string, p: { entryId: string; chatId: string; question: string; pairs: Array<{ question: string; answer: string }>; userId: string }): Promise<void>
  sideCancel(entryId: string): Promise<void>
  /** NC23a: nháp skill từ một tin bằng Model phụ (không lưu). */
  skillDraft(p: { orgId: string; spaceId: string; botId: string; threadId: string; messageId: string; userId: string }): Promise<{ draft: { name: string; description: string; body: string }; source: 'helper' | 'fallback' }>
  /** Địa chỉ WS nội bộ của runtime cho luồng màn hình và terminal. */
  streamUrl(q: Record<string, string>): string
  /** Địa chỉ WS nội bộ của hub cho máy ngoài nối qua `/hand`. */
  handUrl(): string
  secret: string
}

/** Lượt gom toàn cục của runtime có thể đang chạy (tối đa vài chục giây); chờ quá mức này thì báo lỗi, không để HTTP treo. */
export const KB_GAP_GROUP_TIMEOUT_MS = 90_000

/** Các thao tác workflow của runtime trả ngay khi trạng thái đã ghi (vòng chạy nằm nền): chờ quá mức này thì báo lỗi, nhất là cho trang công khai không được treo. */
export const WORKFLOW_CALL_TIMEOUT_MS = 30_000

/** `reason`: mã phụ máy đọc của runtime (vd 'input': đầu vào trang App sai), không suy từ lời. */
export class RuntimeError extends Error {
  constructor(public code: string, message: string, public status: number, public reason?: string) { super(message) }
}

export function httpRuntimeClient(baseUrl: string, secret: string): RuntimeClient {
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(body) })
    if (!res.ok) throw new Error(`runtime ${path} → ${res.status}`)
  }
  const callInternal = async <T>(path: string, body: unknown, o?: { timeoutMs?: number }): Promise<T> => {
    const signal = o?.timeoutMs ? AbortSignal.timeout(o.timeoutMs) : undefined
    const res = await fetch(`${baseUrl}/internal/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(body), signal })
    const j = await res.json().catch(() => ({})) as { code?: string; message?: string; reason?: string }
    if (!res.ok) throw new RuntimeError(j.code ?? 'INTERNAL', j.message ?? `runtime ${path} → ${res.status}`, res.status, typeof j.reason === 'string' ? j.reason : undefined)
    return j as T
  }
  return {
    prompt: (p) => post('/internal/prompt', p),
    cancel: async (botId, o) => {
      const r = await callInternal<{ liveSubagents?: number; failedStale?: number }>('cancel', { botId, ...(o?.stop ? { stop: true } : {}), ...(o?.all ? { all: true } : {}), ...(o?.runIds ? { runIds: o.runIds } : {}) })
      return { liveSubagents: r.liveSubagents ?? 0, failedStale: r.failedStale ?? 0 }
    },
    skipModel: (runId) => callInternal<{ skipped?: boolean }>('skip-model', { runId }).then((r) => ({ skipped: r.skipped === true })),
    botUpdated: (botId) => post('/internal/bot-updated', { botId }),
    sealedPurge: (threadId) => callInternal('sealed/purge', { threadId }, { timeoutMs: 45_000 }),
    fleetOff: async (botId) => { await callInternal('bots/fleet-off', { botId }) },
    newSession: async (session) => { await callInternal('session/renew', { botId: session }, { timeoutMs: 45_000 }) },
    prewarm: async (session) => { await callInternal('session/prewarm', { botId: session }, { timeoutMs: 5_000 }) },
    fork: async (session, p) => { await callInternal('session/fork', { botId: session, messageId: p.messageId }, { timeoutMs: 45_000 }) },
    sideAsk: async (session, p) => { await callInternal('side/ask', { botId: session, ...p }, { timeoutMs: 10_000 }) },
    sideCancel: async (entryId) => { await callInternal('side/cancel', { entryId }) },
    modelsChanged: (orgId, spaceId) => post('/internal/models-changed', { orgId, spaceId }),
    helperChanged: (orgId) => post('/internal/helper-changed', { orgId }),
    modelRest: (orgId, credentialId, until) => post('/internal/model-rest', { orgId, credentialId, until }),
    modelChecked: (orgId, credentialId) => post('/internal/model-checked', { orgId, credentialId }),
    memoryChanged: (spaceId, botId) => post('/internal/memory-changed', { spaceId, ...(botId ? { botId } : {}) }),
    skillsChanged: (spaceId) => post('/internal/skills-changed', { spaceId }),
    modulesChanged: (orgId, botId) => post('/internal/modules-changed', { orgId, ...(botId ? { botId } : {}) }),
    async computer<T>(op: string, body: unknown): Promise<T> {
      const res = await fetch(`${baseUrl}/internal/computer/${op}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(body) })
      const j = await res.json().catch(() => ({})) as { code?: string; message?: string }
      if (!res.ok) throw new RuntimeError(j.code ?? 'INTERNAL', j.message ?? `runtime ${op} → ${res.status}`, res.status)
      return j as T
    },
    internal: callInternal,
    fireRoutine: (p) => callInternal('routines/fire', p),
    runRoutine: (p) => callInternal('routines/run-now', p),
    workflows: (op, body) => callInternal(`workflows/${op}`, body, { timeoutMs: WORKFLOW_CALL_TIMEOUT_MS }),
    async skills<T>(method: string, path: string, body?: unknown): Promise<T> {
      const res = await fetch(`${baseUrl}/internal/skills${path}`, { method, headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      const j = await res.json().catch(() => ({})) as { code?: string; message?: string }
      if (!res.ok) throw new RuntimeError(j.code ?? 'INTERNAL', j.message ?? `runtime skills ${path} → ${res.status}`, res.status)
      return j as T
    },
    connectorsConnected: (connectionId) => post('/internal/connectors/connected', { connectionId }),
    connectorsRefresh: (connectionId) => post('/internal/connectors/refresh', { connectionId }),
    connectorsDecline: async (p) => { await callInternal('connectors/decline', p) },
    connectorsChanged: (p) => post('/internal/connectors/changed', p),
    skillDraft: (p) => callInternal('skill-draft', p, { timeoutMs: 30_000 }),
    kbSearch: (p) => callInternal<{ hits?: unknown[]; reranked?: boolean | null }>('kb/search', p).then((r) => ({ hits: r.hits ?? [], reranked: r.reranked ?? null })),
    kbProbe: (p) => callInternal('kb/probe', p),
    kbGapGroup: (p) => callInternal<{ grouped?: number }>('kb/gaps/group', p, { timeoutMs: KB_GAP_GROUP_TIMEOUT_MS }).then((r) => r.grouped ?? 0),
    kbSyncProbe: (p) => callInternal('kb/sync/probe', p, { timeoutMs: 60_000 }),
    streamUrl: (q) => `${baseUrl.replace(/^http/, 'ws')}/internal/computer-stream?${new URLSearchParams(q)}`,
    handUrl: () => `${baseUrl.replace(/^http/, 'ws')}/internal/hand`,
    secret,
  }
}

export function createNoopRuntime(): RuntimeClient & { calls: Array<[string, ...unknown[]]> } {
  const calls: Array<[string, ...unknown[]]> = []
  return {
    calls,
    prompt: async (p) => { calls.push(['prompt', p]) },
    cancel: async (botId, o) => { calls.push(o?.all ? ['cancel', { botId, all: true }] : ['cancel', botId]); if (o?.stop) calls.push(['cancel', botId, { stop: true }]); return { liveSubagents: 0, failedStale: 0 } },
    skipModel: async (runId) => { calls.push(['skipModel', runId]); return { skipped: true } },
    botUpdated: async (botId) => { calls.push(['botUpdated', botId]) },
    // Không có runtime thì không có gì được xoá: không báo đã xoá.
    sealedPurge: async (threadId) => { calls.push(['sealedPurge', threadId]); return { result: 'busy' } },
    fleetOff: async (botId) => { calls.push(['fleetOff', botId]) },
    newSession: async (session) => { calls.push(['newSession', session]) },
    prewarm: async (session) => { calls.push(['prewarm', session]) },
    fork: async (session, p) => { calls.push(['fork', session, p]) },
    sideAsk: async (session, p) => { calls.push(['sideAsk', session, p]) },
    sideCancel: async (entryId) => { calls.push(['sideCancel', entryId]) },
    modelsChanged: async (orgId) => { calls.push(['modelsChanged', orgId]) },
    helperChanged: async (orgId) => { calls.push(['helperChanged', orgId]) },
    modelRest: async (orgId, credentialId, until) => { calls.push(['modelRest', { orgId, credentialId, until }]) },
    modelChecked: async (orgId, credentialId) => { calls.push(['modelChecked', { orgId, credentialId }]) },
    memoryChanged: async (spaceId, botId) => { calls.push(['memoryChanged', { spaceId, botId }]) },
    skillsChanged: async (spaceId) => { calls.push(['skillsChanged', spaceId]) },
    modulesChanged: async (orgId, botId) => { calls.push(['modulesChanged', orgId, ...(botId ? [botId] : [])]) },
    computer: async (op, body) => {
      calls.push([`computer.${op}`, body])
      const out: Record<string, unknown> = {
        status: { online: false, state: 'stopped', lease: null, files: [] }, overview: { machines: [], ram: { usedMb: 0, totalMb: 0 } },
        'teach/start': { sessionId: 'noop' }, 'teach/get': { state: 'draft', error: null, draft: null, markdown: null }, 'teach/steps': { steps: [] },
        'teach/trial': { runId: 'noop' }, 'teach/save': { skillId: 'noop', name: 'noop' },
      }
      return (out[op] ?? {}) as never
    },
    internal: async (path, body) => { calls.push([`internal ${path}`, body]); return { ok: true } as never },
    fireRoutine: async (p) => { calls.push(['fireRoutine', p]); return { routineRunId: 'noop', runId: 'noop' } },
    runRoutine: async (p) => { calls.push(['runRoutine', p]); return { routineRunId: 'noop' } },
    workflows: async (op, body) => { calls.push([`workflows.${op}`, body]); return { ok: true } },
    skills: async (method, path, body) => {
      calls.push([`skills.${method} ${path}`, body])
      const now = new Date().toISOString()
      if (method === 'POST' && path === '') return { id: 'noop' } as never
      if (method === 'POST' && path === '/github/preview') return { name: 'noop', description: '', body: '# noop', sourceUrl: String((body as { url?: string })?.url ?? '') } as never
      if (method === 'GET' && (path.startsWith('?') || path.startsWith('/bots/'))) return { skills: [] } as never
      return (method === 'GET' ? { id: path.slice(1).split('?')[0], name: 'noop', description: '', source: 'manual', body: '#', allSpaces: false, spaceIds: [], createdAt: now, updatedAt: now, bots: [] } : { ok: true }) as never
    },
    connectorsConnected: async (connectionId) => { calls.push(['connectors.connected', { connectionId }]) },
    connectorsRefresh: async (connectionId) => { calls.push(['connectors.refresh', { connectionId }]) },
    connectorsDecline: async (p) => { calls.push(['connectors.decline', p]) },
    connectorsChanged: async (p) => { calls.push(['connectors.changed', p]) },
    skillDraft: async (p) => { calls.push(['skillDraft', p]); return { draft: { name: 'bao-cao-doanh-thu', description: 'Dùng khi cần báo cáo doanh thu.', body: 'Bước 1: mở {tệp}.' }, source: 'helper' as const } },
    kbSearch: async (p) => { calls.push(['kbSearch', p]); return { hits: [], reranked: null } },
    kbProbe: async (p) => { calls.push(['kbProbe', p]); return { ok: true, dims: 1024, ms: 1 } },
    kbGapGroup: async (p) => { calls.push(['kbGapGroup', p]); return 0 },
    kbSyncProbe: async (p) => { calls.push(['kbSyncProbe', p]); return { ok: true, title: 'anphat.vn/ho-tro', count: 2, skipped: 0, failed: 0, config: { startUrl: p.link, mode: 'prefix', prefix: p.link, maxPages: 100 } } },
    streamUrl: () => 'ws://127.0.0.1:1/internal/computer-stream',
    handUrl: () => 'ws://127.0.0.1:1/internal/hand',
    secret: 'noop',
  }
}
