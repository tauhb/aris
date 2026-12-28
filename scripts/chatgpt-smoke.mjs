// Đo gói ChatGPT thật: đăng nhập device code, thử model, vòng tool, ảnh, tham số, làm mới token.
// Token chỉ nằm trong bộ nhớ của tiến trình này, không ghi file, không in. Ghi kết quả đã che ra file ở tham số đầu.
// Chạy: node scripts/chatgpt-smoke.mjs <file-kết-quả.json>
import { randomUUID } from 'node:crypto'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const out = process.argv[2]
if (!out) throw new Error('thiếu đường dẫn file kết quả')

const pnpm = join(import.meta.dirname, '../node_modules/.pnpm')
const dir = readdirSync(pnpm).find((d) => d.startsWith('@earendil-works+pi-ai@1.4.0'))
const { openaiCodexOAuth } = await import(pathToFileURL(join(pnpm, dir, 'node_modules/@earendil-works/pi-ai/dist/auth/oauth/openai-codex.js')).href)

const BASE = 'https://chatgpt.com/backend-api/codex'
const RED_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
const TOOL = { type: 'function', name: 'get_time', description: 'Lấy giờ hiện tại', parameters: { type: 'object', properties: {}, additionalProperties: false }, strict: null }
const results = { startedAt: new Date().toISOString(), turns: [] }

let cred
const secrets = () => [cred?.access, cred?.refresh, cred?.accountId].filter(Boolean)
const redact = (s) => secrets().reduce((t, x) => t.split(x).join('[đã che]'), String(s))
const save = () => writeFileSync(out, redact(JSON.stringify(results, null, 1)))

const headers = (extra = {}) => ({
  authorization: `Bearer ${cred.access}`, 'chatgpt-account-id': cred.accountId, 'OpenAI-Beta': 'responses=experimental',
  accept: 'text/event-stream', 'content-type': 'application/json', originator: 'aris', 'User-Agent': 'aris/0.1', 'session-id': randomUUID(), ...extra,
})

const baseBody = (model) => ({
  model, store: false, stream: true, instructions: 'Trả lời thật ngắn.', text: { verbosity: 'low' }, include: ['reasoning.encrypted_content'],
  prompt_cache_key: randomUUID(), tool_choice: 'auto', parallel_tool_calls: false,
})
const user = (text) => ({ role: 'user', content: [{ type: 'input_text', text }] })

/** Gửi một request, đọc hết luồng, trả tóm tắt không chứa token. */
async function call(name, body, extraHeaders) {
  const row = { name, model: body.model }
  const started = Date.now()
  try {
    const res = await fetch(`${BASE}/responses`, { method: 'POST', headers: headers(extraHeaders), body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) })
    row.status = res.status
    row.rateHeaders = Object.fromEntries([...res.headers].filter(([k]) => k.startsWith('x-codex') || k === 'retry-after'))
    if (!res.ok) { row.error = (await res.text()).slice(0, 600); return row }
    const events = {}
    let text = '', buffer = '', outputItems = []
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk
      const parts = buffer.split('\n\n')
      buffer = parts.pop() ?? ''
      for (const part of parts) {
        const data = part.split('\n').find((l) => l.startsWith('data:'))?.slice(5).trim()
        if (!data || data === '[DONE]') continue
        const e = JSON.parse(data)
        events[e.type] = (events[e.type] ?? 0) + 1
        if (e.type === 'response.output_text.delta') text += e.delta
        if (e.type === 'response.output_item.done') outputItems.push(e.item)
        if (e.type === 'response.completed' || e.type === 'response.failed' || e.type === 'response.incomplete') {
          row.final = e.type
          row.usage = e.response?.usage
          row.responseError = e.response?.error ?? e.response?.incomplete_details
          if (e.response?.model) row.servedModel = e.response.model
        }
      }
    }
    row.events = events
    row.text = text.slice(0, 200)
    row.outputTypes = outputItems.map((i) => i.type)
    row.outputItems = outputItems
    return row
  } catch (e) {
    row.exception = String(e?.message ?? e).slice(0, 300)
    return row
  } finally {
    row.ms = Date.now() - started
  }
}

async function record(name, body, extraHeaders) {
  const row = await call(name, body, extraHeaders)
  const { outputItems, ...printable } = row
  results.turns.push(printable)
  save()
  console.log(`${name} · ${body.model}: ${row.status ?? 'lỗi'} ${row.final ?? ''} ${row.error ?? row.exception ?? row.text ?? ''}`.slice(0, 200))
  return row
}

async function toolRound(model, label, lite) {
  const input = [user('Hãy gọi tool get_time rồi trả lời giờ.')]
  const first = lite
    ? { ...baseBody(model), instructions: undefined, input: [{ type: 'additional_tools', role: 'developer', tools: [TOOL] }, { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'Trả lời thật ngắn.' }] }, ...input], reasoning: { context: 'all_turns' } }
    : { ...baseBody(model), input, tools: [TOOL] }
  const extra = lite ? { 'x-openai-internal-codex-responses-lite': 'true' } : undefined
  const a = await record(`${label}:vòng 1`, first, extra)
  const called = a.outputItems?.find((i) => i.type === 'function_call')
  if (!called) return
  const second = { ...first, input: [...first.input, ...a.outputItems.filter((i) => i.type === 'function_call' || i.type === 'reasoning'), { type: 'function_call_output', call_id: called.call_id, output: '09:30' }] }
  await record(`${label}:vòng 2`, second, extra)
}

const controller = new AbortController()
setTimeout(() => controller.abort(), 15 * 60 * 1000)
cred = await openaiCodexOAuth.login({
  signal: controller.signal,
  prompt: async () => 'device_code',
  notify: (e) => console.log(JSON.stringify(e)),
})
results.loggedInAt = new Date().toISOString()
results.credFields = Object.keys(cred)
results.accessExpiresInMinutes = Math.round((cred.expires - Date.now()) / 60_000)
console.log('Đăng nhập xong, bắt đầu đo')
save()

// Danh sách model theo tài khoản, nếu backend có trả.
try {
  const res = await fetch(`${BASE}/models?client_version=0.160.0`, { headers: headers({ accept: 'application/json' }), signal: AbortSignal.timeout(30_000) })
  results.modelsStatus = res.status
  const j = await res.json().catch(() => null)
  results.models = (j?.models ?? j?.data ?? []).map((m) => ({ slug: m.slug ?? m.id, contextWindow: m.context_window, visibility: m.visibility, inputModalities: m.input_modalities }))
} catch (e) { results.modelsError = String(e?.message ?? e).slice(0, 300) }
save()

const listed = results.models?.filter((m) => m.visibility === undefined || m.visibility === 'list').map((m) => m.slug) ?? []
const all = listed.length ? listed : ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna']

for (const model of all) await record('chữ', { ...baseBody(model), input: [user('Trả lời đúng một chữ: ok')] })

for (const model of ['gpt-6.1-sol', 'gpt-6-luna', 'gpt-5.6-luna']) {
  await toolRound(model, 'tool')
  await record('ảnh', { ...baseBody(model), input: [{ role: 'user', content: [{ type: 'input_text', text: 'Ảnh này màu gì? Trả lời một chữ.' }, { type: 'input_image', image_url: RED_PNG, detail: 'low' }] }] })
}
await toolRound('gpt-5.6-luna', 'tool lite', true)

// Runner gửi gì thì backend có nhận không: quyết định gateway phải bỏ những trường nào.
const plain = { ...baseBody('gpt-6-luna'), input: [user('Trả lời đúng một chữ: ok')] }
const { instructions: _omit, ...noInstructions } = plain
await record('thiếu instructions', noInstructions)
await record('mục system trong input', { ...noInstructions, input: [{ role: 'system', content: 'Trả lời thật ngắn.' }, user('Trả lời đúng một chữ: ok')] })
for (const [field, value] of [['max_output_tokens', 64], ['temperature', 0.5], ['metadata', { a: 'b' }], ['user', 'aris'], ['service_tier', 'auto'], ['stream_options', { include_obfuscation: false }]]) {
  await record(`có ${field}`, { ...plain, [field]: value })
}
await record('originator khác rỗng thì sao: bỏ originator', plain, { originator: '' })

// Làm mới hai lần: refresh token có xoay không, token mới còn gọi được không.
results.refresh = []
for (let i = 0; i < 2; i++) {
  const before = cred.refresh
  try {
    const next = await openaiCodexOAuth.refresh(cred, AbortSignal.timeout(30_000))
    results.refresh.push({ rotated: next.refresh !== before, returnedRefresh: !!next.refresh, expiresInMinutes: Math.round((next.expires - Date.now()) / 60_000) })
    cred = { ...cred, ...next, refresh: next.refresh || before }
  } catch (e) { results.refresh.push({ error: redact(String(e?.message ?? e)).slice(0, 300) }); break }
  save()
}
await record('sau làm mới', plain)
results.finishedAt = new Date().toISOString()
save()
console.log('Xong')
