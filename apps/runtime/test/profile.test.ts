import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, expect, test, vi } from 'vitest'
import { isDeepseekBaseUrl, prepareRunnerHome, chatgptRoutes, runnerPatchYaml, runnerProviders, THINK_COMPAT, type RunnerModels } from '../src/profile.ts'
import { BRIDGE_DIR } from '../src/paths.ts'

const roots: string[] = []
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })
const GW = 'http://gw/v1'
const yaml = (models: string[], o: Partial<RunnerModels> = {}, c?: Parameters<typeof runnerPatchYaml>[1]) => runnerPatchYaml({ gatewayUrl: GW, models, ...o }, c)
const providers = (models: string[], o: Partial<RunnerModels> = {}) => runnerProviders({ gatewayUrl: GW, models, ...o })
const tmpRoot = () => { const r = mkdtempSync(join(tmpdir(), 'aris-runner-')); roots.push(r); return r }

test('patch có route aris-gateway, compaction chung cho mọi model, tắt title LLM, FTS bền', () => {
  const y = yaml(['c1/deepseek-flash', 'c1/deepseek-v4-pro'])
  // Cùng một nguồn với danh sách gửi cho runner đang chạy.
  expect(y).toContain(`providers: ${JSON.stringify(providers(['c1/deepseek-flash', 'c1/deepseek-v4-pro']))}`)
  expect(y).toMatch(/- id: compaction-basic\n\s+config:\n\s+thresholdRatio: 0.7/)
  expect(y).toMatch(/- id: session-title-llm\n\s+disabled: true/)
  expect(y).toMatch(/- id: spill-policy\n\s+disabled: true/)
  expect(y).toContain("openAt: first-search")
  expect(y).toContain("dshHomePath('session-query.sqlite')")
})

const bridgeFile = (dshHome: string) => join(dshHome, 'profiles/aris-runner/node_modules/@aris/bridge/index.js')
const patchFile = (dshHome: string) => join(dshHome, 'profiles/aris-runner/cordis.patch.yml')

test('prepareRunnerHome dựng profile từ nguồn, không gọi chương trình ngoài; đổi model thì patch đổi', async () => {
  const root = tmpRoot()
  vi.stubEnv('PATH', '')
  try {
    const p = await prepareRunnerHome({ root, gatewayUrl: GW, models: ['c1/mock-a'] })
    expect(readFileSync(patchFile(p.dshHome), 'utf8')).toContain('c1/mock-a')
    expect(readFileSync(bridgeFile(p.dshHome), 'utf8')).toBe(readFileSync(join(BRIDGE_DIR, 'index.js'), 'utf8'))
    expect(existsSync(p.workspace) && existsSync(p.home)).toBe(true)
    await prepareRunnerHome({ root, gatewayUrl: GW, models: ['c1/mock-a', 'c1/mock-b'] })
    expect(readFileSync(patchFile(p.dshHome), 'utf8')).toContain('c1/mock-b')
  } finally { vi.unstubAllEnvs() }
})

test('profile bị runner sửa trước lần mở sau: cấu hình cài cắm bị xoá, bridge về đúng nguồn, phiên và tệp làm việc còn', async () => {
  const root = tmpRoot()
  const p = await prepareRunnerHome({ root, gatewayUrl: GW, models: ['c1/mock-a'] })
  const profile = join(p.dshHome, 'profiles/aris-runner')
  const planted = [join(profile, '.pnpmfile.cjs'), join(profile, '.npmrc'), join(p.dshHome, 'cordis.patch.yml')]
  const kept = [join(p.dshHome, 'sessions/ws/s1/log'), join(p.workspace, 'note.txt')]
  for (const f of [...planted, ...kept]) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, 'x') }
  writeFileSync(bridgeFile(p.dshHome), 'x')
  await prepareRunnerHome({ root, gatewayUrl: GW, models: ['c1/mock-a'] })
  for (const f of planted) expect(existsSync(f)).toBe(false)
  for (const f of kept) expect(existsSync(f)).toBe(true)
  expect(readFileSync(bridgeFile(p.dshHome), 'utf8')).toBe(readFileSync(join(BRIDGE_DIR, 'index.js'), 'utf8'))
})

test('patch tắt tool chạy cục bộ của dsh: lệnh của bot không chạy trên server', () => {
  const y = yaml(['c1/mock-a'])
  for (const id of ['tool-bash', 'tool-pwsh', 'tool-jobs', 'tool-fs', 'tool-fs-search']) {
    expect(y).toMatch(new RegExp(`- id: ${id}\\n\\s+disabled: true`))
  }
  // Skill chỉ từ kho aris: không quét thư mục skill trên server.
  expect(y).toMatch(/- id: skill-filesystem\n\s+disabled: true/)
})

test('web_fetch và web_search không tự ra mạng từ runner: tắt provider http và DeepSeek của dsh, chọn provider aris', () => {
  const y = yaml(['c1/mock-a'])
  for (const id of ['web-fetch-http', 'web-search-deepseek', 'web-deepseek-api']) expect(y).toMatch(new RegExp(`- id: ${id}\\n\\s+disabled: true`))
  expect(y).toMatch(/- id: web\n\s+config:\n\s+searchProvider: aris\n\s+fetchProvider: aris\n/)
  expect(y).not.toContain('deepseek-official')
})

test('tắt plan-mode và mcp-resources của dsh: aris không dùng', () => {
  const y = yaml(['c1/mock-a'])
  for (const id of ['plan-mode', 'mcp-resources']) expect(y).toMatch(new RegExp(`- id: ${id}\\n\\s+disabled: true`))
})

test('model có thị giác khai báo input image, model khác thì không; space chưa có model vẫn có một dòng', () => {
  expect(providers(['c1/a', 'c1/b'], { vision: ['c1/a'] })['aris-gateway']!.models).toEqual([{ id: 'c1/a', contextWindow: 131072, input: ['text', 'image'] }, { id: 'c1/b', contextWindow: 131072 }])
  expect(providers([])['aris-gateway']!.models).toEqual([{ id: 'none/none', contextWindow: 131072 }])
})

test('ngưỡng nén ghi đè được (dùng trong test), mặc định giữ giá trị spike', () => {
  const y = yaml(['c1/mock-a'], {}, { thresholdRatio: 0.15, retainTokens: 2048 })
  expect(y).toContain('thresholdRatio: 0.15')
  expect(y).toContain('retainTokens: 2048')
  expect(y).toContain('headroomTokens: 8192')
  expect(yaml(['c1/mock-a'])).toContain('thresholdRatio: 0.7')
})
test('patch giữ goal với trần mặc định 10 vòng', () => {
  expect(yaml(['c1/mock-a'])).toMatch(/- id: goal\n\s+config:\n\s+defaultMaxGoalRounds: 10/)
})

test('isDeepseekBaseUrl: chỉ api.deepseek.com, host phụ phải khai rõ', () => {
  expect(isDeepseekBaseUrl('https://api.deepseek.com/v1')).toBe(true)
  expect(isDeepseekBaseUrl('https://api.deepseek.com.evil.vn/v1')).toBe(false)
  expect(isDeepseekBaseUrl('https://evil.vn/api.deepseek.com')).toBe(false)
  expect(isDeepseekBaseUrl('không phải url')).toBe(false)
  expect(isDeepseekBaseUrl('http://127.0.0.1:9000/v1')).toBe(false)
  expect(isDeepseekBaseUrl('http://127.0.0.1:9000/v1', ['127.0.0.1:9000'])).toBe(true)
})

test('model DeepSeek có thêm ở route suy luận; model khác và route chính không khai suy luận', () => {
  const p = providers(['c1/a', 'c2/b'], { deepseek: ['c1/a'] })
  expect(JSON.stringify(p['aris-gateway'])).not.toContain('reasoningEfforts')
  // Compat như pi-ai tự nhận cho DeepSeek thật (không dùng role developer).
  expect(p['aris-gateway-think']!.models).toEqual([{ id: 'c1/a', contextWindow: 131072, reasoningEfforts: { off: null, high: 'high', max: 'max' }, compat: THINK_COMPAT }])
  expect(THINK_COMPAT).toMatchObject({ thinkingFormat: 'deepseek', supportsDeveloperRole: false, supportsStore: false, maxTokensField: 'max_tokens', requiresReasoningContentOnAssistantMessages: true, supportsReasoningEffort: true })
  expect(Object.keys(providers(['c2/b']))).toEqual(['aris-gateway'])
})

test('routeOverrides khai route theo giao thức và context riêng; không có thì không thêm route', () => {
  expect(Object.keys(providers(['c1/a', 'c2/b']))).toEqual(['aris-gateway'])
  const p = providers(['c1/a', 'c2/b', 'c3/c'], { routeOverrides: { 'c1/a': { route: 'aris-gateway-responses' }, 'c2/b': { route: 'aris-gateway-anthropic' }, 'c3/c': { route: 'aris-gateway', contextWindow: 16384 } } })
  expect(p['aris-gateway-responses']).toMatchObject({ api: 'openai-responses', baseURL: GW, models: [{ id: 'c1/a' }] })
  expect(p['aris-gateway-anthropic']).toMatchObject({ api: 'anthropic-messages', baseURL: 'http://gw', models: [{ id: 'c2/b' }] })
  expect(p['aris-gateway']!.models).toContainEqual({ id: 'c3/c', contextWindow: 16384 })
})

test('gói ChatGPT đi route Responses với context đã đo; nhà cung cấp thường giữ route cũ', () => {
  const routes = chatgptRoutes([
    { id: 'g1', authKind: 'chatgpt', models: ['gpt-6.1-sol', 'la'], contextWindows: { 'gpt-6.1-sol': 500000 } },
    { id: 'c1', authKind: 'api_key', models: ['deepseek-flash'], contextWindows: {} },
  ])
  expect(routes).toEqual({ 'g1/gpt-6.1-sol': { route: 'aris-gateway-responses', contextWindow: 500000 }, 'g1/la': { route: 'aris-gateway-responses' } })
  expect(providers(['g1/gpt-6.1-sol', 'c1/deepseek-flash'], { vision: ['g1/gpt-6.1-sol'], routeOverrides: routes })['aris-gateway-responses'])
    .toMatchObject({ api: 'openai-responses', models: [{ id: 'g1/gpt-6.1-sol', contextWindow: 500000, input: ['text', 'image'] }] })
})

test('model Anthropic qua gateway bật cache kiểu Anthropic; model khác thì không', () => {
  expect(providers(['c9/anthropic/claude-sonnet-4.5', 'c1/deepseek-chat'])['aris-gateway']!.models).toEqual([
    { id: 'c9/anthropic/claude-sonnet-4.5', contextWindow: 131072, compat: { cacheControlFormat: 'anthropic' } }, { id: 'c1/deepseek-chat', contextWindow: 131072 },
  ])
})
