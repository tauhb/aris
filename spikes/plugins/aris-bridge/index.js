// aris-bridge: nối runner dsh với control plane aris. Mỗi bot là một session `bot-<id>#<segment>`.
import { randomUUID } from 'node:crypto'

export const name = 'aris-bridge'
export const inject = ['agents']

const userMessage = (text) => Object.freeze({
  id: randomUUID(),
  role: 'user',
  content: Object.freeze([Object.freeze({ type: 'text', text })]),
  source: Object.freeze({ kind: 'user' }),
})

const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: value }],
}

/** Tool spike; bản thật sẽ proxy sang control plane qua rpc.call. */
const TOOL_FACTORIES = {
  aris_echo: () => ({
    name: 'aris_echo',
    description: 'Echo back the given text.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
    output: TEXT_OUTPUT,
    async execute(args) { return String(args?.text ?? '') },
  }),
  aris_time: () => ({
    name: 'aris_time',
    description: 'Return the current ISO time.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: TEXT_OUTPUT,
    async execute() { return new Date().toISOString() },
  }),
}

function registerBotTools(agentCtx, toolNames = []) {
  for (const n of toolNames) {
    const make = TOOL_FACTORIES[n]
    if (make) agentCtx.tools.register(make())
  }
}

export function apply(ctx) {
  const url = process.env.ARIS_CONTROL_URL
  const token = process.env.ARIS_RUNNER_TOKEN
  if (!url) throw new Error('aris-bridge: thiếu ARIS_CONTROL_URL')

  /** botId → { handle, segment, runId, model } */
  const bots = new Map()
  /** agent.id → botId */
  const botOfAgent = new Map()
  let ws
  let closed = false

  const send = (msg) => { if (ws?.readyState === 1) ws.send(JSON.stringify(msg)) }
  const sessionIdOf = (botId, segment) => `bot-${botId}#${segment}`

  async function ensure(msg) {
    const { botId, model } = msg
    const started = performance.now()
    const existing = bots.get(botId)
    if (existing) return send({ type: 'ensured', botId, sessionId: existing.handle.agent.id, resumed: true, ms: 0 })
    const segment = 1
    const sessionId = sessionIdOf(botId, segment)
    const agentOptions = { provider: 'aris-gateway', model }
    let handle
    let resumed = false
    const setup = async (agentCtx) => { registerBotTools(agentCtx, msg.tools) }
    try {
      handle = await ctx.agents.resume({ resumeSessionId: sessionId, agentOptions, setup })
      resumed = true
    } catch {
      handle = await ctx.agents.create({ sessionId, meta: { cwd: process.env.ARIS_WORKSPACE ?? process.cwd() }, agentOptions, setup })
    }
    ctx.get('permissionPresets')?.set(handle.agent.session, 'workspace-write')
    bots.set(botId, { handle, segment, runId: undefined, model })
    botOfAgent.set(handle.agent.id, botId)
    send({ type: 'ensured', botId, sessionId, resumed, ms: Math.round(performance.now() - started) })
  }

  function prompt({ botId, runId, mode, text }) {
    const bot = bots.get(botId)
    if (!bot) return send({ type: 'error', botId, message: 'bot chưa ensure' })
    bot.runId = runId
    const msg = userMessage(text)
    if (mode === 'steer') bot.handle.agent.steer(msg)
    else bot.handle.agent.followup(msg)
  }

  function cancel({ botId }) {
    bots.get(botId)?.handle.agent.cancel('user')
  }

  function recentTranscript(session, limit = 10) {
    const lines = []
    for (let seq = session.seq - 1; seq >= 0 && lines.length < limit; seq--) {
      const ev = session.eventAt(seq)
      if (ev?.type !== 'user/message' && ev?.type !== 'assistant/message') continue
      // user/message chứa thẳng tin trong data; assistant/message để trong data.message.
      const text = ((ev.data.message ?? ev.data).content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('')
      if (text.startsWith('Current runtime context') || text.startsWith('<system-reminder>')) continue
      if (text) lines.unshift(`${ev.type === 'user/message' ? 'Người dùng' : 'Bot'}: ${text}`)
    }
    return lines.join('\n')
  }
  function latestSummary(session) {
    for (let seq = session.seq - 1; seq >= 0; seq--) {
      const ev = session.eventAt(seq)
      if (ev?.type === 'compaction/summary') return (ev.data.summary ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('')
    }
    return ''
  }
  async function rotate({ botId }) {
    const started = performance.now()
    const bot = bots.get(botId)
    await bot.handle.agent.whenIdle()
    const old = bot.handle.agent.session
    const carry = [
      'Đây là phần tiếp nối của cùng một cuộc trò chuyện. Bối cảnh trước đó:',
      latestSummary(old),
      recentTranscript(old),
    ].filter(Boolean).join('\n\n')
    const segment = bot.segment + 1
    const sessionId = sessionIdOf(botId, segment)
    const next = await ctx.agents.create({ sessionId, meta: { cwd: process.env.ARIS_WORKSPACE ?? process.cwd() }, agentOptions: { provider: 'aris-gateway', model: bot.model } })
    next.agent.inject(userMessage(carry))
    botOfAgent.delete(bot.handle.agent.id)
    await bot.handle.dispose()
    bots.set(botId, { ...bot, handle: next, segment })
    botOfAgent.set(next.agent.id, botId)
    send({ type: 'rotated', botId, sessionId, ms: Math.round(performance.now() - started) })
  }

  async function onMessage(raw) {
    const msg = JSON.parse(String(raw))
    try {
      if (msg.type === 'session.ensure') await ensure(msg)
      else if (msg.type === 'session.prompt') prompt(msg)
      else if (msg.type === 'session.cancel') cancel(msg)
      else if (msg.type === 'debug.services') {
        const names = ['ssh', 'fs', 'subprocess', 'sandbox', 'sandboxPolicy', 'shell', 'shellEnv', 'workingDirectory', 'tools', 'systemPrompt']
        send({ type: 'debug.services', present: Object.fromEntries(names.map((n) => [n, ctx.get(n) !== undefined])) })
      }
      else if (msg.type === 'session.rotate') await rotate(msg)
      else if (msg.type === 'history.search') {
        const bot = bots.get(msg.botId)
        const page = await ctx.get('sessionQuery').searchEvents({ sessionId: bot.handle.agent.id, query: msg.query, limit: 10 })
        const raw = JSON.stringify(page)
        send({ type: 'history.result', botId: msg.botId, hits: page?.items?.length ?? 0, raw: raw.slice(0, 2000) })
      }
      else ctx.emit('aris-bridge/message', msg)
    } catch (error) {
      send({ type: 'error', botId: msg.botId, message: String(error?.stack ?? error) })
    }
  }

  function connect() {
    if (closed) return
    ws = new WebSocket(url)
    ws.addEventListener('open', () => send({ type: 'hello', token }))
    ws.addEventListener('message', (e) => { void onMessage(e.data) })
    ws.addEventListener('close', () => { if (!closed) setTimeout(connect, 500) })
    ws.addEventListener('error', () => {})
  }

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const botId = botOfAgent.get(agent.id)
    if (!botId || frame.type !== 'chunk' || frame.chunk.type !== 'text-delta') return
    send({ type: 'stream.chunk', botId, runId: bots.get(botId)?.runId, text: frame.chunk.text })
  })
  ctx.on('session/event', (session, event) => {
    const botId = botOfAgent.get(session.id)
    if (!botId) return
    send({ type: 'event.durable', botId, seq: event.seq, eventType: event.type, data: event.data })
  })
  ctx.on('agent/status', ({ agent, status }) => {
    const botId = botOfAgent.get(agent.id)
    if (botId) send({ type: 'status', botId, status })
  })

  /** cardId → resolve(decision) */
  const pendingCards = new Map()
  ctx.on('approval/request', (req, next) => {
    const botId = botOfAgent.get(req.agent.id)
    if (!botId) return next()
    const cardId = randomUUID()
    send({ type: 'card.request', botId, cardId, toolName: req.toolName, callId: req.callId, runId: bots.get(botId)?.runId })
    return new Promise((resolve) => {
      pendingCards.set(cardId, resolve)
      req.signal?.addEventListener('abort', () => { pendingCards.delete(cardId); resolve('cancelled') })
    })
  })
  ctx.on('aris-bridge/message', (msg) => {
    if (msg.type !== 'approval.answer') return
    const resolve = pendingCards.get(msg.cardId)
    if (resolve) { pendingCards.delete(msg.cardId); resolve(msg.decision) }
  })

  connect()
  ctx.effect(() => () => {
    closed = true
    ws?.close()
    return Promise.all([...bots.values()].map((b) => b.handle.dispose()))
  })
}
