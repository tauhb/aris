import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { BRIDGE_DIR } from './paths.ts'
import { writeRunnerFiles } from './runner-files.ts'
import { claimRunnerRoot, killUserProcesses, runnerUserOf } from './runner-user.ts'

/** Route theo giao thức và context riêng của từng model. */
export type RouteOverrides = Record<string, { route: string; contextWindow?: number }>

/** Gói ChatGPT nói giao thức Responses với gateway; context lấy từ danh sách model của hãng lúc kết nối. */
export function chatgptRoutes(creds: Array<{ id: string; authKind: string; models: string[]; contextWindows: Record<string, number> }>): RouteOverrides {
  return Object.fromEntries(creds.filter((c) => c.authKind === 'chatgpt').flatMap((c) => c.models.map((m) => [`${c.id}/${m}`, {
    route: 'aris-gateway-responses', ...(c.contextWindows[m] ? { contextWindow: c.contextWindows[m] } : {}),
  }])))
}

export interface CompactionPolicy { thresholdRatio: number; headroomTokens: number; maxTokens: number; retainTokens: number }
const COMPACTION: CompactionPolicy = { thresholdRatio: 0.7, headroomTokens: 8192, maxTokens: 4096, retainTokens: 8192 }

/** Route thứ hai chỉ cho model DeepSeek của bot có đặt mức suy luận. Route chính không khai suy luận nên request y như trước. */
export const THINKING_PROVIDER = 'aris-gateway-think'

export { isDeepseekBaseUrl } from '@aris/contracts'

/**
 * Compat của route suy luận, giống những gì pi-ai tự nhận cho api.deepseek.com.
 * developer role bị DeepSeek từ chối bằng 422; reasoning_content phải gửi lại ở lượt assistant sau khi gọi tool.
 */
export const THINK_COMPAT: Record<string, string | boolean> = {
  thinkingFormat: 'deepseek',
  supportsReasoningEffort: true,
  supportsDeveloperRole: false,
  supportsStore: false,
  maxTokensField: 'max_tokens',
  requiresReasoningContentOnAssistantMessages: true,
}

/** Model của một runner. `models`, `vision`, `deepseek` ở dạng `credId/model`; `deepseek` là các model DeepSeek. */
export interface RunnerModels { gatewayUrl: string; models: string[]; vision?: string[]; deepseek?: string[]; routeOverrides?: RouteOverrides }

/**
 * Mục `providers` của llm-pi-ai. Ghi vào cấu hình lúc mở runner, và gửi thẳng cho bridge khi danh sách model đổi lúc runner đang chạy.
 * Model DeepSeek có thêm ở route suy luận, nơi khai mức off/high/max.
 * Không khai suy luận ngay ở route chính: pi-ai gửi `thinking: disabled` cho mọi model có khai suy luận mà không chọn mức,
 * nên bot để mặc định (null) sẽ bị tắt suy luận. Tách route để null vẫn không gửi gì.
 */
export function runnerProviders({ gatewayUrl, vision = [], deepseek = [], routeOverrides = {}, ...o }: RunnerModels): Record<string, { models: object[]; [k: string]: unknown }> {
  const models = o.models.length ? o.models : ['none/none']
  // Model Anthropic qua OpenRouter: bật cache_control theo kiểu Anthropic để phần đầu prompt được cache.
  const anthropicLike = (m: string) => /^(anthropic\/|claude)/i.test(m.slice(m.indexOf('/') + 1))
  // Model có thị giác khai báo input image: dsh mới gửi ảnh từ kết quả tool (spike 2B).
  const row = (m: string) => ({ id: m, contextWindow: routeOverrides[m]?.contextWindow ?? 131072, ...(vision.includes(m) ? { input: ['text', 'image'] } : {}) })
  const provider = (displayName: string, api: string, baseURL: string, rows: object[]) => ({ displayName, apiKeyEnv: 'ARIS_RUNNER_TOKEN', api, baseURL, models: rows })
  const think = models.filter((m) => deepseek.includes(m))
  const routed = (route: string) => models.filter((m) => routeOverrides[m]?.route === route)
  const responses = routed('aris-gateway-responses'), anthropic = routed('aris-gateway-anthropic')
  return {
    'aris-gateway': provider('aris gateway', 'openai-completions', gatewayUrl, models.map((m) => ({ ...row(m), ...(anthropicLike(m) ? { compat: { cacheControlFormat: 'anthropic' } } : {}) }))),
    // off: null là "bật không gửi mức": pi-ai khi đó gửi thinking disabled. high/max gửi thinking enabled kèm reasoning_effort.
    // pi-ai tự nhận DeepSeek theo baseURL, mà baseURL ở đây là gateway aris (localhost) nên mọi giá trị riêng của DeepSeek bị nhận sai.
    // Khai tay đúng những giá trị nó sẽ tự nhận với api.deepseek.com và khác với nhận theo gateway (xem THINK_COMPAT).
    ...(think.length ? { [THINKING_PROVIDER]: provider('aris gateway (suy luận)', 'openai-completions', gatewayUrl, think.map((m) => ({ ...row(m), reasoningEfforts: { off: null, high: 'high', max: 'max' }, compat: THINK_COMPAT }))) } : {}),
    ...(responses.length ? { 'aris-gateway-responses': provider('aris-gateway-responses', 'openai-responses', gatewayUrl, responses.map(row)) } : {}),
    ...(anthropic.length ? { 'aris-gateway-anthropic': provider('aris-gateway-anthropic', 'anthropic-messages', gatewayUrl.replace(/\/v1$/, ''), anthropic.map(row)) } : {}),
  }
}

/** Lớp patch của profile aris-runner; mọi giá trị đều do spike GĐ 0 chốt. compaction chỉ ghi đè trong test. */
export function runnerPatchYaml(m: RunnerModels, compaction: Partial<CompactionPolicy> = {}): string {
  const c = { ...COMPACTION, ...compaction }
  return [
    '- id: llm-pi-ai',
    '  config:',
    // JSON cũng là YAML hợp lệ.
    `    providers: ${JSON.stringify(runnerProviders(m))}`,
    '',
    // Ngưỡng nén như nhau cho mọi model nên đặt chung, không kê từng model: mục này không đổi được khi runner đang chạy.
    '- id: compaction-basic',
    '  config:',
    `    thresholdRatio: ${c.thresholdRatio}`,
    `    headroomTokens: ${c.headroomTokens}`,
    `    maxTokens: ${c.maxTokens}`,
    `    retainTokens: ${c.retainTokens}`,
    '',
    // spill-policy ghi phần dư ra tệp tạm trên runner mà bot không đọc lại được (tool-fs tắt): bridge giữ toàn văn trong kho của nó (NC2).
    '- id: spill-policy',
    '  disabled: true',
    '',
    '- id: session-title-llm',
    '  disabled: true',
    '',
    // Lệnh shell và file của bot chạy trong máy tính của bot (aris-hand), không chạy trên server aris.
    ...['tool-bash', 'tool-pwsh', 'tool-jobs', 'tool-fs', 'tool-fs-search'].flatMap((id) => [`- id: ${id}`, '  disabled: true', '']),
    // web_fetch không tự ra mạng từ runner trên server aris: provider `http` của dsh không chặn mạng nội bộ (SSRF tới localhost, 169.254.169.254).
    // Tắt nó, chọn provider `aris` của bridge (runtime tải theo luật egress).
    // web_search cũng chỉ đi provider `aris` (runtime chạy chuỗi tìm kiếm của công ty). Tắt hai plugin DeepSeek của dsh-base
    // (`web-search-deepseek` đăng ký deepseek-official, `web-deepseek-api` đăng ký deepseek-search-api / deepseek-fetch-api):
    // chúng tự đọc DEEPSEEK_API_KEY trong môi trường và gọi thẳng api.deepseek.com từ runner.
    '- id: web',
    '  config:',
    '    searchProvider: aris',
    '    fetchProvider: aris',
    '',
    ...['web-fetch-http', 'web-search-deepseek', 'web-deepseek-api'].flatMap((id) => [`- id: ${id}`, '  disabled: true', '']),
    // Aris không dùng chế độ lập kế hoạch và tài nguyên MCP của dsh: tắt để không có tool ngoài bảng nhãn rủi ro.
    ...['plan-mode', 'mcp-resources'].flatMap((id) => [`- id: ${id}`, '  disabled: true', '']),
    // Skill chỉ đến từ kho aris (provider trong bridge), không quét thư mục trên server.
    '- id: skill-filesystem',
    '  disabled: true',
    '',
    // Tối đa 4 subagent sống cùng lúc cho mỗi bot (dsh từ chối cái thứ 5 bằng ACTIVATION_LIMIT_REACHED); maxDepth giữ mặc định 1.
    '- id: subagent',
    '  config:',
    '    maxActiveSubagents: 4',
    '',
    // Goal mặc định 256 vòng, mỗi vòng một lời gọi model. Giữ goal cho bot nhưng đặt trần mặc định thấp (bridge chặn xin quá 20).
    '- id: goal',
    '  config:',
    '    defaultMaxGoalRounds: 10',
    '',
    '- id: session-query-sqlite',
    '  config:',
    "    path: !!js dshHomePath('session-query.sqlite')",
    '    openAt: first-search',
    '',
  ].join('\n')
}

/** Dựng thư mục runner của space: profile (bridge và cấu hình), home, workspace. Gọi mỗi lần mở runner. Có uidBase thì mọi tệp do chính uid của space tạo. */
export async function prepareRunnerHome(o: RunnerModels & { root: string; uidBase?: number; compaction?: Partial<CompactionPolicy> }) {
  claimRunnerRoot(o.root, o.uidBase)
  const files = { root: o.root, bridgeDir: BRIDGE_DIR, patch: runnerPatchYaml(o, o.compaction) }
  const dirs = { dshHome: join(o.root, 'dsh-home'), home: join(o.root, 'home'), workspace: join(o.root, 'workspace') }
  const user = runnerUserOf(o.root)
  if (!user) {
    if (o.uidBase !== undefined) throw new Error('thư mục runner chưa có uid riêng')
    writeRunnerFiles(files)
    return dirs
  }
  await killUserProcesses(user)
  // Runtime không tự ghi vào thư mục runner: runner đặt sẵn symlink thì root sẽ ghi hay xoá chỗ khác.
  const done = promisify(execFile)(process.execPath, [fileURLToPath(new URL('./runner-files.ts', import.meta.url))], { ...user, cwd: '/', env: { PATH: process.env.PATH }, timeout: 60_000, killSignal: 'SIGKILL' })
  // Tiến trình bị giết trước khi đọc hết: lỗi EPIPE của stdin không được làm sập runtime.
  done.child.stdin!.on('error', () => {})
  done.child.stdin!.end(JSON.stringify(files))
  await done
  return { ...dirs, user, tmp: join(o.root, 'tmp') }
}
