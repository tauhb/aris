#!/usr/bin/env node
// `codex` giả cho test, nói đúng dạng giao thức đã đo trên Codex CLI 0.160.0 (docs/design/codex-cli/ghi-chep-do.md).
// FAKE_CODEX_HOME giữ trạng thái: file `logged-out`, thư mục `threads/`, nhật ký `args.log`, `requests.log`.
// Tin người dùng quyết định kịch bản: có CHẠY thì xin duyệt lệnh, TREO thì chờ Dừng, HẾT LƯỢT thì lỗi hạn mức, còn lại trả `OK: <tin>`.
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('codex-cli 0.160.0'); process.exit(0) }

const home = process.env.FAKE_CODEX_HOME ?? process.cwd()
mkdirSync(join(home, 'threads'), { recursive: true })
appendFileSync(join(home, 'args.log'), `${JSON.stringify({ args, cwd: process.cwd(), keys: ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN'].filter((k) => process.env[k]) })}\n`)

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`)
const note = (method, params) => send({ method, params })
const pending = new Map()
let nextReq = 0
const ask = (method, params) => new Promise((resolve) => { const id = nextReq++; pending.set(id, resolve); send({ id, method, params }) })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const threadFile = (id) => join(home, 'threads', id)
/** Lượt đang chạy: hàm huỷ của kịch bản TREO. */
let interrupt = null

async function say(threadId, turnId, text, phase) {
  const id = `msg_${randomUUID()}`
  note('item/started', { item: { type: 'agentMessage', id, text: '', phase, memoryCitation: null, delivery: null, questions: null }, threadId, turnId })
  for (const delta of text.match(/.{1,6}/gsu) ?? []) note('item/agentMessage/delta', { threadId, turnId, itemId: id, delta })
  note('item/completed', { item: { type: 'agentMessage', id, text, phase, memoryCitation: null, delivery: null, questions: null }, threadId, turnId })
}
const usage = (threadId, turnId) => note('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: {
  total: { totalTokens: 999999, inputTokens: 999000, cachedInputTokens: 1, cacheWriteInputTokens: 0, outputTokens: 999, reasoningOutputTokens: 0 },
  last: { totalTokens: 1120, inputTokens: 1100, cachedInputTokens: 1000, cacheWriteInputTokens: 0, outputTokens: 20, reasoningOutputTokens: 0 }, modelContextWindow: 258400 } })

async function runTurn(threadId, turn, text) {
  const turnId = turn.id
  const finish = (status, error = null) => note('turn/completed', { threadId, turn: { ...turn, status, error } })
  note('turn/started', { threadId, turn })
  if (text.includes('TREO')) {
    await new Promise((resolve) => { interrupt = resolve })
    interrupt = null
    return finish('interrupted')
  }
  if (text.includes('HẾT LƯỢT')) {
    note('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 7200 }, secondary: null } })
    return finish('failed', { message: 'usage limit', codexErrorInfo: 'usageLimitExceeded', additionalDetails: null })
  }
  if (text.includes('CHẠY')) {
    await say(threadId, turnId, 'Em chạy lệnh trong thư mục làm việc.', 'commentary')
    const id = `exec-${randomUUID()}`
    const command = '/bin/zsh -lc "touch da-chay.txt"'
    const item = { type: 'commandExecution', id, command, cwd: process.cwd(), processId: '1', source: 'unifiedExecStartup', commandActions: [{ type: 'unknown', command: 'touch da-chay.txt' }], aggregatedOutput: null, durationMs: 0 }
    note('item/started', { item: { ...item, status: 'inProgress', exitCode: null }, threadId, turnId })
    const { decision } = await ask('item/commandExecution/requestApproval', {
      kind: 'command', threadId, turnId, itemId: id, startedAtMs: Date.now(), environmentId: 'local', command, cwd: process.cwd(), commandActions: item.commandActions,
      proposedExecpolicyAmendment: ['/bin/zsh', '-lc', 'touch da-chay.txt'], availableDecisions: ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['/bin/zsh', '-lc', 'touch da-chay.txt'] } }, 'cancel'],
    })
    appendFileSync(join(home, 'requests.log'), `${JSON.stringify({ decision })}\n`)
    if (decision === 'cancel') { note('item/completed', { item: { ...item, status: 'declined', exitCode: null }, threadId, turnId }); return finish('interrupted') }
    if (decision === 'accept') writeFileSync(join(process.cwd(), 'da-chay.txt'), '')
    note('item/completed', { item: { ...item, status: decision === 'accept' ? 'completed' : 'declined', exitCode: decision === 'accept' ? 0 : null }, threadId, turnId })
    usage(threadId, turnId)
    await say(threadId, turnId, decision === 'accept' ? 'Đã chạy xong.' : 'Lệnh bị từ chối nên em dừng.', 'final_answer')
    usage(threadId, turnId)
    return finish('completed')
  }
  await say(threadId, turnId, `OK: ${text}`, 'final_answer')
  usage(threadId, turnId)
  finish('completed')
}

async function handle(m) {
  const reply = (result) => send({ id: m.id, result })
  const fail = (code, message) => send({ id: m.id, error: { code, message } })
  switch (m.method) {
    case 'initialize': return reply({ userAgent: 'fake-codex/0.160.0', codexHome: home, platformFamily: 'unix', platformOs: 'macos' })
    case 'initialized': return undefined
    case 'account/read': return reply(existsSync(join(home, 'logged-out')) ? { account: null, requiresOpenaiAuth: true } : { account: { type: 'chatgpt', email: 'chu-may@bi-mat.vn', planType: 'plus' }, requiresOpenaiAuth: true })
    case 'model/list': return reply({ data: [{ id: 'gpt-6.1-sol', hidden: false, isDefault: true }, { id: 'gpt-6-luna', hidden: false, isDefault: false }, { id: 'an-di', hidden: true, isDefault: false }], nextCursor: null })
    case 'account/rateLimits/read': return reply({ rateLimits: { primary: { usedPercent: 2, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, secondary: { usedPercent: 87, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 86400 }, planType: 'plus' } })
    case 'account/login/start':
      reply({ type: 'chatgptDeviceCode', loginId: 'login-1', verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'FAKE-CODE1' })
      await sleep(Number(process.env.FAKE_CODEX_LOGIN_MS ?? 300))
      rmSync(join(home, 'logged-out'), { force: true })
      return note('account/login/completed', { loginId: 'login-1', success: true, error: null })
    case 'account/login/cancel': return reply({ status: 'canceled' })
    case 'thread/start': {
      const id = randomUUID()
      writeFileSync(threadFile(id), JSON.stringify(m.params))
      appendFileSync(join(home, 'requests.log'), `${JSON.stringify({ method: m.method, params: m.params })}\n`)
      return reply({ thread: { id }, model: m.params?.model, approvalPolicy: m.params?.approvalPolicy })
    }
    case 'thread/resume':
      if (!existsSync(threadFile(m.params?.threadId))) return fail(-32600, `no rollout found for thread id ${m.params?.threadId}`)
      appendFileSync(join(home, 'requests.log'), `${JSON.stringify({ method: m.method, params: m.params })}\n`)
      return reply({ thread: { id: m.params.threadId } })
    case 'turn/start': {
      const turn = { id: randomUUID(), items: [], status: 'inProgress', error: null }
      reply({ turn })
      const text = m.params.input.filter((i) => i.type === 'text').map((i) => i.text).join('\n')
      appendFileSync(join(home, 'requests.log'), `${JSON.stringify({ method: m.method, model: m.params.model, approvalPolicy: m.params.approvalPolicy, text })}\n`)
      return void runTurn(m.params.threadId, turn, text)
    }
    case 'turn/interrupt':
      reply({})
      interrupt?.()
      return undefined
    default:
      return m.id === undefined ? undefined : fail(-32601, `method not found: ${m.method}`)
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === undefined && pending.has(m.id)) { const r = pending.get(m.id); pending.delete(m.id); r(m.result ?? {}); return }
  void handle(m)
}).on('close', () => process.exit(0))
