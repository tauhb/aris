#!/usr/bin/env node
// `claude` giả cho test, nói đúng dạng đã đo trên Claude Code 2.1.260 (docs/design/agent-cli/ghi-chep-do.md).
// FAKE_AGENT_HOME giữ trạng thái: file `logged-out`, thư mục `threads/`, nhật ký `args.log`, `requests.log`.
// Tin người dùng quyết định kịch bản: CHẠY xin duyệt lệnh, ĐỌC <đường dẫn> đọc file, TREO chờ Dừng, HẾT LƯỢT lỗi hạn mức, còn lại trả `OK: <tin>`.
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('2.1.260 (Claude Code)'); process.exit(0) }

const home = process.env.FAKE_AGENT_HOME ?? process.cwd()
mkdirSync(join(home, 'threads'), { recursive: true })
appendFileSync(join(home, 'args.log'), `${JSON.stringify({ args, cwd: process.cwd(), keys: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDECODE'].filter((k) => process.env[k]) })}\n`)
const note = (o) => appendFileSync(join(home, 'requests.log'), `${JSON.stringify(o)}\n`)
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`)

const at = args.indexOf('--resume')
const resume = at >= 0 ? args[at + 1] : null
if (resume && !existsSync(join(home, 'threads', resume))) {
  send({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [`No conversation found with session ID: ${resume}`], session_id: randomUUID() })
  process.stderr.write(`No conversation found with session ID: ${resume}\n`)
  setTimeout(() => process.exit(1), 20)
} else run()

function run() {
  const sessionId = resume ?? randomUUID()
  const asks = new Map()
  let stop = null
  let queue = Promise.resolve()

  const say = (text) => {
    for (const chunk of text.match(/.{1,6}/gsu) ?? []) send({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: chunk } }, session_id: sessionId, parent_tool_use_id: null })
    send({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, session_id: sessionId, parent_tool_use_id: null })
  }
  const toolUse = (name, input) => {
    const id = `toolu_${randomUUID()}`
    send({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, session_id: sessionId, parent_tool_use_id: null })
    return id
  }
  const toolResult = (id, content, isError) => send({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, session_id: sessionId, parent_tool_use_id: null })
  const finish = (extra = {}) => send({
    type: 'result', subtype: 'success', is_error: false, session_id: sessionId,
    usage: { input_tokens: 18, cache_creation_input_tokens: 200, cache_read_input_tokens: 1000, output_tokens: 20 }, ...extra,
  })
  const ask = (tool_name, input, tool_use_id) => new Promise((resolve) => {
    const request_id = randomUUID()
    asks.set(request_id, resolve)
    send({ type: 'control_request', request_id, request: { subtype: 'can_use_tool', tool_name, display_name: tool_name, input, tool_use_id, permission_suggestions: [{ type: 'addRules' }] } })
  })

  async function turn(content) {
    const text = (Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : String(content))
    note({ method: 'turn', text, images: Array.isArray(content) ? content.filter((b) => b.type === 'image').length : 0 })
    writeFileSync(join(home, 'threads', sessionId), '')
    send({ type: 'system', subtype: 'init', session_id: sessionId, cwd: process.cwd(), tools: ['Bash', 'Read'], permissionMode: 'default' })
    if (existsSync(join(home, 'logged-out'))) {
      send({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Failed to authenticate: OAuth session expired and could not be refreshed' }] }, session_id: sessionId, parent_tool_use_id: null })
      return finish({ is_error: true, result: 'Failed to authenticate: OAuth session expired and could not be refreshed' })
    }
    if (text.includes('TREO')) {
      const id = toolUse('Bash', { command: 'sleep 40' })
      await new Promise((resolve) => { stop = resolve })
      stop = null
      toolResult(id, 'Interrupted', true)
      return finish({ subtype: 'error_during_execution', is_error: true, errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use'] })
    }
    if (text.includes('HẾT LƯỢT')) {
      send({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 7200, rateLimitType: 'seven_day' }, session_id: sessionId })
      return finish({ is_error: true, result: "You've hit your usage limit" })
    }
    if (text.includes('CHẠY')) {
      say('Em chạy lệnh trong thư mục làm việc.')
      // "CHẠY NGUY HIỂM" xin duyệt một lệnh lưới chặn bắt; CLI giả không chạy lệnh thật, chỉ tạo file đánh dấu.
      const command = text.includes('NGUY HIỂM') ? 'rm -rf /etc' : 'touch da-chay.txt'
      const id = toolUse('Bash', { command, description: 'Tạo file' })
      const r = await ask('Bash', { command, description: 'Tạo file' }, id)
      note({ decision: r.behavior, updatedInput: r.updatedInput ?? null })
      if (r.behavior !== 'allow') { toolResult(id, r.message, true); say('Lệnh bị từ chối nên em dừng.'); return finish({ result: 'Lệnh bị từ chối nên em dừng.' }) }
      writeFileSync(join(process.cwd(), 'da-chay.txt'), '')
      toolResult(id, '', false)
      say('Đã chạy xong.')
      return finish({ result: 'Đã chạy xong.' })
    }
    const read = /ĐỌC (\S+)/.exec(text)
    if (read) {
      const id = toolUse('Read', { file_path: read[1] })
      const r = await ask('Read', { file_path: read[1] }, id)
      if (r.behavior !== 'allow') { toolResult(id, r.message, true); say('Không được phép đọc.'); return finish() }
      try {
        const got = readFileSync(read[1], 'utf8')
        toolResult(id, got, false); say(`ĐỌC ĐƯỢC: ${got}`)
      } catch (e) { toolResult(id, e.message, true); say(`KHÔNG ĐỌC ĐƯỢC: ${e.code}`) }
      return finish()
    }
    const answer = `OK: ${text}`
    say(answer)
    finish({ result: answer })
  }

  const handleControl = (m) => {
    const ok = (response = {}) => send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } })
    const r = m.request
    note({ control: r.subtype, model: r.model })
    switch (r.subtype) {
      case 'initialize': return ok({
        commands: [], agents: [], current_permission_mode: 'default', pid: process.pid,
        models: [{ value: 'default' }, { value: 'opus[1m]' }, { value: 'sonnet' }, { value: 'haiku' }],
        account: existsSync(join(home, 'logged-out')) ? { tokenSource: 'none', apiProvider: 'firstParty' } : { email: 'chu.may@example.com', organization: 'chu.may@example.com', subscriptionType: 'Claude Max', apiProvider: 'firstParty' },
      })
      case 'set_model': return ok()
      case 'interrupt':
        for (const id of asks.keys()) send({ type: 'control_cancel_request', request_id: id })
        ok({ still_queued: [] })
        stop?.()
        return undefined
      default: return send({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: `không hỗ trợ ${r.subtype}` } })
    }
  }

  createInterface({ input: process.stdin }).on('line', (line) => {
    let m
    try { m = JSON.parse(line) } catch { return }
    if (m.type === 'control_request') return handleControl(m)
    if (m.type === 'control_response') {
      const resolve = asks.get(m.response?.request_id)
      asks.delete(m.response?.request_id)
      return resolve?.(m.response?.response)
    }
    if (m.type === 'user') queue = queue.then(() => turn(m.message?.content))
    return undefined
  }).on('close', () => process.exit(0))
}
