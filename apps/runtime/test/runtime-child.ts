// Một runtime thật trong tiến trình riêng để test giết được bằng SIGKILL. Nhận lệnh JSON từng dòng ở stdin, in sự kiện JSON ra stdout (dòng bắt đầu bằng "@@").
import { createInterface } from 'node:readline'
import { eq } from 'drizzle-orm'
import { createDb, saveRunPrompt, schema, withTenant } from '@aris/db'
import { startRuntime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const env = process.env
const out = (o: Record<string, unknown>) => process.stdout.write(`@@${JSON.stringify(o)}\n`)
const { db } = createDb(env.TEST_DB!)
// Máy chủ MCP giả chạy ở tiến trình cha: mở đúng các cổng đó, chỉ tới 127.0.0.1.
const net = env.TEST_CONNECTOR_NET ? JSON.parse(env.TEST_CONNECTOR_NET) as { ca: string; ports: number[]; mcpUrls: Record<string, string> } : null
const testing = net ? { connectorNet: { timeoutMs: 5000, maxBytes: 1 << 20, lookup: async () => ['127.0.0.1'], isBlocked: (ip: string) => ip !== '127.0.0.1', ca: net.ca, ports: net.ports, google: { mcpUrls: net.mcpUrls } } } : undefined
const rt = await startRuntime({
  db, master: Buffer.from(env.TEST_MASTER!, 'hex'), dataDir: env.TEST_DATA!, gatewayUrl: env.TEST_GATEWAY!, internalSecret: 'test', ...(env.TEST_MAX_RUNNERS ? { maxRunners: Number(env.TEST_MAX_RUNNERS) } : {}),
  computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: env.TEST_HAND! }, ...(testing ? { testing } : {}),
})
const post = rt.projector.postCard.bind(rt.projector)
rt.projector.postCard = async (...a) => { const messageId = await post(...a); out({ ev: 'card', messageId, card: a[2] }); return messageId }
// Như main.ts: SIGTERM tắt runtime êm (đỗ lượt đang chờ duyệt rồi dọn).
process.on('SIGTERM', async () => { await rt.close(); process.exit(0) })
rt.projector.onFinish(async (runId, status) => { out({ ev: 'finished', runId, status }) })
out({ ev: 'ready' })

createInterface({ input: process.stdin }).on('line', async (line) => {
  const c = JSON.parse(line) as Record<string, string>
  try {
    if (c.cmd === 'prompt') {
      const n = c.space ?? '1'
      await db.insert(schema.run).values({ id: c.runId!, orgId: 'o1', spaceId: `s${n}`, threadId: `th${n}`, botId: `b${n}` })
      await rt.supervisor.prompt({ botId: privateSession(`b${n}`), runId: c.runId!, text: c.text!, mode: 'followup' })
    } else if (c.cmd === 'send') {
      // Như API: lượt và lời nhắn ghi cùng transaction, rồi mới gửi cho runtime (không chờ).
      const mode = (c.mode ?? 'followup') as 'followup' | 'queue'
      await withTenant(db, { userId: 'u1', orgId: 'o1' }, async (tx) => {
        await tx.insert(schema.run).values({ id: c.runId!, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', ...(mode === 'queue' ? { status: 'waiting' } : {}) })
        await saveRunPrompt(tx, Buffer.from(env.TEST_MASTER!, 'hex'), { runId: c.runId!, spaceId: 's1', prompt: { text: c.text! } })
      })
      void rt.supervisor.promptFromApi({ botId: privateSession('b1'), runId: c.runId!, text: c.text!, mode })
    } else if (c.cmd === 'deliver') void rt.supervisor.promptFromApi({ botId: privateSession('b1'), runId: c.runId!, text: c.text!, mode: (c.mode ?? 'followup') as 'followup' | 'queue' | 'steer' })
    else if (c.cmd === 'answer') await rt.gate.answer({ cardId: c.cardId!, userId: c.userId ?? 'u1', decision: c.decision as 'once' | 'deny' | 'routine', ...(c.note ? { note: c.note } : {}) })
    else if (c.cmd === 'drop') {
      // Chỉ cắt kết nối runner, runtime vẫn sống.
      const hub = (rt.supervisor as unknown as { o: { hub: { conns: Map<string, { terminate(): void }> } } }).o.hub
      for (const ws of hub.conns.values()) ws.terminate()
    } else if (c.cmd === 'routine') await rt.scheduler.runNow(c.routineId!, 'u1')
    else if (c.cmd === 'sweep') await rt.supervisor.sweep(Date.now() + Number(c.minutes) * 60_000)
    else if (c.cmd === 'budget') await rt.budgetParking.sweep(new Date())
    else if (c.cmd === 'issue') await rt.issueWork.kick()
    else if (c.cmd === 'retry') { if (!(await rt.budgetParking.retry(c.runId!))) throw new Error('CHUA_THU_DUOC') }
    else if (c.cmd === 'models') await rt.supervisor.restartRunners('o1', 's1')
    else if (c.cmd === 'steer') {
      // Tin chen của người tới đúng lúc runner đang mất: `cut` là 'models' (tắt để đổi model) hay 'drop' (mất kết nối).
      const hub = (rt.supervisor as unknown as { o: { hub: { conns: Map<string, { terminate(): void }>; connected(s: string): boolean; send(s: string, m: { type: string }): boolean } } }).o.hub
      const steer = (text: string) => { void rt.supervisor.promptFromApi({ botId: privateSession('b1'), runId: c.runId!, text, mode: 'steer' }) }
      if (c.cut === 'none') { steer(c.text!); return out({ ev: 'done', id: c.id, runner: null }) }
      if (c.cut === 'after') {
        // Tin tới khi runner còn tốt, runner tắt trước khi bot đọc.
        steer(c.text!)
        await new Promise((r) => setTimeout(r, Number(c.ms)))
        await rt.supervisor.restartRunners('o1', 's1')
        return out({ ev: 'done', id: c.id, runner: null })
      }
      if (c.cut === 'loop') {
        // Runner nào vừa nhận lời gửi cũng chết ngay.
        const send = hub.send.bind(hub)
        hub.send = (s, m) => { const ok = send(s, m); if (m.type === 'session.prompt') process.kill(rt.supervisor.runnerOf('s1')!.pid!, 'SIGKILL'); return ok }
        process.kill(rt.supervisor.runnerOf('s1')!.pid!, 'SIGKILL')
        steer(c.text!)
        return out({ ev: 'done', id: c.id, runner: null })
      }
      const cut = c.cut === 'drop' ? undefined : rt.supervisor.restartRunners('o1', 's1')
      if (c.cut === 'starting') {
        // Lượt đã duyệt vừa rời hàng, runner mới còn đang mở.
        while ((await db.select().from(schema.run).where(eq(schema.run.id, c.runId!)))[0]!.status !== 'queued') await new Promise((r) => setTimeout(r, 2))
      } else if (c.cut === 'die') {
        // Runtime chết khi việc tắt runner còn dở.
        steer(c.text!)
        await new Promise((r) => setTimeout(r, 20))
        process.kill(process.pid, 'SIGKILL')
      }
      if (!cut) { for (const ws of hub.conns.values()) ws.terminate(); while (hub.connected('space:s1')) await new Promise((r) => setTimeout(r, 5)) }
      steer(c.text!)
      if (c.then) steer(c.then)
      if (c.next) {
        // Lượt cũ đã đỗ nên API mở lượt mới cho tin thường.
        while ((await db.select().from(schema.run).where(eq(schema.run.id, c.runId!)))[0]!.status === 'running') await new Promise((r) => setTimeout(r, 2))
        await db.insert(schema.run).values({ id: 'r2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
        void rt.supervisor.promptFromApi({ botId: privateSession('b1'), runId: 'r2', text: c.next, mode: 'followup' })
      }
      await cut
    } else if (c.cmd === 'stop') {
      // Người bấm Dừng mà runner chưa kịp dừng: lệnh dừng không tới bridge (`reach`: tới như thường).
      const hub = (rt.supervisor as unknown as { o: { hub: { send(s: string, m: { type: string }): boolean } } }).o.hub
      const send = hub.send.bind(hub)
      if (!c.reach) hub.send = (s, m) => (m.type === 'session.cancel' ? true : send(s, m))
      await rt.supervisor.cancel(privateSession('b1'), { stop: true, ...(c.runIds ? { runIds: JSON.parse(c.runIds) as string[] } : {}) })
    } else if (c.cmd === 'close') { await rt.close(); process.exit(0) }
    out({ ev: 'done', id: c.id, runner: rt.supervisor.runnerOf('s1')?.pid ?? null })
  } catch (e) { out({ ev: 'done', id: c.id, error: (e as Error).message }) }
})
