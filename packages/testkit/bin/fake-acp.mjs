#!/usr/bin/env node
// CLI ACP giả cho test: `grok`, `copilot`, `opencode`, `muse` trỏ về file này. Theo tài liệu giao thức ACP, CHƯA đo với CLI thật.
// FAKE_AGENT_HOME giữ trạng thái: file `logged-out`, thư mục `threads/`, nhật ký `args.log`, `requests.log`.
// Tin người dùng quyết định kịch bản: CHẠY xin duyệt lệnh, ĐỌC <đường dẫn> đọc file, TREO chờ Dừng, HẾT LƯỢT lỗi hạn mức, còn lại trả `OK: <tin>`.
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const name = basename(process.argv[1])
if (args.includes('--version')) { console.log(`${name} 1.4.0`); process.exit(0) }
const ARGS = { grok: 'agent stdio --no-auto-update', copilot: '--acp', opencode: 'acp', muse: 'acp' }
if (args.join(' ') !== ARGS[name]) { console.error('sai tham số'); process.exit(2) }
if (name === 'muse' && process.env.MUSE_EXPERIMENTAL_ACP !== 'on') { console.error('muse acp cần MUSE_EXPERIMENTAL_ACP=on'); process.exit(2) }

const home = process.env.FAKE_AGENT_HOME ?? process.cwd()
mkdirSync(join(home, 'threads'), { recursive: true })
appendFileSync(join(home, 'args.log'), `${JSON.stringify({ args, cwd: process.cwd(), keys: ['XAI_API_KEY', 'COPILOT_PROVIDER_API_KEY'].filter((k) => process.env[k]) })}\n`)
const note = (o) => appendFileSync(join(home, 'requests.log'), `${JSON.stringify(o)}\n`)
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
const loggedOut = () => existsSync(join(home, 'logged-out'))
const threadFile = (id) => join(home, 'threads', id)
const AUTH = { code: -32000, message: 'Authentication required' }
const MODELS = {
  grok: { models: { currentModelId: 'grok-5', availableModels: [{ modelId: 'grok-5', name: 'Grok 5' }, { modelId: 'grok-5-mini', name: 'Grok 5 Mini' }] } },
  muse: { models: { currentModelId: 'muse-2', availableModels: [{ modelId: 'muse-2', name: 'Muse 2' }] } },
  opencode: { configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'opencode/go', options: [{ value: 'opencode/go', name: 'Go' }, { value: 'opencode/fast', name: 'Fast' }] }] },
  copilot: {},
}
const CAPS = {
  grok: { loadSession: true, sessionCapabilities: { resume: {} } },
  muse: { loadSession: true, sessionCapabilities: { resume: {} } },
  opencode: { loadSession: true },
  copilot: {},
}
let authed = name !== 'grok'
let nextReq = 0
const pending = new Map()
let stop = null
const ask = (method, params) => new Promise((resolve) => { const id = `q${nextReq++}`; pending.set(id, resolve); send({ id, method, params }) })
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } })
const say = (sessionId, text) => { for (const chunk of text.match(/.{1,6}/gsu) ?? []) update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } }) }
const OPTIONS = [{ optionId: 'o1', name: 'Một lần', kind: 'allow_once' }, { optionId: 'o2', name: 'Luôn', kind: 'allow_always' }, { optionId: 'o3', name: 'Từ chối', kind: 'reject_once' }]

async function prompt(sessionId, text) {
  update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'đang nghĩ' } })
  update(sessionId, { sessionUpdate: 'available_commands_update', availableCommands: [] })
  if (text.includes('TREO')) {
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 't-treo', title: 'sleep 40', kind: 'execute', status: 'in_progress' })
    await new Promise((resolve) => { stop = resolve })
    stop = null
    return { stopReason: 'cancelled' }
  }
  if (text.includes('HẾT LƯỢT')) throw { code: -32000, message: 'usage limit reached' }
  if (text.includes('CHẠY')) {
    say(sessionId, 'Em chạy lệnh trong thư mục làm việc.')
    // "CHẠY NGUY HIỂM" xin duyệt một lệnh lưới chặn bắt; CLI giả không chạy lệnh thật, chỉ tạo file đánh dấu.
    const command = text.includes('NGUY HIỂM') ? 'rm -rf /etc' : 'touch da-chay.txt'
    const toolCall = { toolCallId: 't1', title: command, kind: 'execute', status: 'pending', rawInput: { command } }
    update(sessionId, { sessionUpdate: 'tool_call', ...toolCall })
    const { outcome } = await ask('session/request_permission', { sessionId, toolCall, options: OPTIONS })
    note({ decision: outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome })
    if (outcome.outcome === 'cancelled') return { stopReason: 'cancelled' }
    if (outcome.optionId === 'o3') {
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed' })
      say(sessionId, 'Lệnh bị từ chối nên em dừng.')
      return { stopReason: 'end_turn' }
    }
    writeFileSync(join(process.cwd(), 'da-chay.txt'), '')
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
    say(sessionId, 'Đã chạy xong.')
    return { stopReason: 'end_turn', usage: { inputTokens: 300, outputTokens: 20, cachedReadTokens: 100, cachedWriteTokens: 0, totalTokens: 420 } }
  }
  const read = /ĐỌC (\S+)/.exec(text)
  if (read) {
    const toolCall = { toolCallId: 't2', title: `Đọc ${read[1]}`, kind: 'read', status: 'pending', locations: [{ path: read[1] }] }
    update(sessionId, { sessionUpdate: 'tool_call', ...toolCall })
    const { outcome } = await ask('session/request_permission', { sessionId, toolCall, options: OPTIONS })
    if (outcome.outcome !== 'selected' || outcome.optionId === 'o3') { say(sessionId, 'Không được phép đọc.'); return { stopReason: 'end_turn' } }
    try {
      const got = readFileSync(read[1], 'utf8')
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed' })
      say(sessionId, `ĐỌC ĐƯỢC: ${got}`)
    } catch (e) {
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'failed' })
      say(sessionId, `KHÔNG ĐỌC ĐƯỢC: ${e.code}`)
    }
    return { stopReason: 'end_turn' }
  }
  say(sessionId, `OK: ${text}`)
  return { stopReason: 'end_turn' }
}

async function handle(m) {
  const reply = (result) => send({ id: m.id, result })
  const fail = (e) => send({ id: m.id, error: e })
  const p = m.params ?? {}
  if (m.method !== 'session/update') note({ method: m.method, params: m.method === 'session/prompt' ? { sessionId: p.sessionId, text: p.prompt?.filter((b) => b.type === 'text').map((b) => b.text).join('\n'), images: p.prompt?.filter((b) => b.type === 'image').length } : p })
  switch (m.method) {
    case 'initialize': return reply({ protocolVersion: 1, agentCapabilities: CAPS[name], authMethods: name === 'grok' ? [{ id: 'cached_token', name: 'Đã đăng nhập' }] : [], agentInfo: { name, version: '1.4.0' } })
    case 'authenticate':
      if (loggedOut() || p.methodId !== 'cached_token') return fail(AUTH)
      authed = true
      return reply({})
    case 'session/new': {
      if (!authed || loggedOut()) return fail(AUTH)
      if (!isAbsolute(p.cwd ?? '')) return fail({ code: -32602, message: 'cwd phải là đường dẫn tuyệt đối' })
      const sessionId = `ses_${randomUUID().replaceAll('-', '')}`
      writeFileSync(threadFile(sessionId), '')
      return reply({ sessionId, ...MODELS[name] })
    }
    case 'session/resume': case 'session/load':
      if (!authed || loggedOut()) return fail(AUTH)
      if (!existsSync(threadFile(p.sessionId))) return fail({ code: -32002, message: 'Session not found' })
      if (m.method === 'session/load') say(p.sessionId, 'Tin cũ phát lại khi nạp phiên.')
      return reply(MODELS[name])
    case 'session/set_model': case 'session/set_config_option': return reply({})
    case 'session/prompt': {
      const text = (p.prompt ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')
      return prompt(p.sessionId, text).then(reply, fail)
    }
    case 'session/cancel':
      stop?.()
      for (const [id, resolve] of pending) { pending.delete(id); resolve({ outcome: { outcome: 'cancelled' } }) }
      return undefined
    default:
      return m.id === undefined ? undefined : fail({ code: -32601, message: `không hỗ trợ ${m.method}` })
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch { return }
  if (m.jsonrpc !== '2.0') return send({ id: m.id ?? null, error: { code: -32600, message: 'thiếu jsonrpc' } })
  if (m.method === undefined) {
    const resolve = pending.get(m.id)
    pending.delete(m.id)
    return resolve?.(m.result)
  }
  return void handle(m)
}).on('close', () => process.exit(0))
