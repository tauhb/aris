// THROWAWAY: Spike A câu (c). Một runtime chạy trong tiến trình con để tiến trình cha giết được bằng SIGKILL.
// Đọc lệnh JSON từng dòng ở stdin, in sự kiện JSON từng dòng ra stdout (dòng bắt đầu bằng "@@").
import { createInterface } from 'node:readline'
import { createDb, schema } from '../../packages/db/src/index.ts'
import { startRuntime } from '../../apps/runtime/src/index.ts'
import { privateSession } from '../../apps/runtime/src/session-key.ts'

const env = process.env
const out = (o: Record<string, unknown>) => process.stdout.write(`@@${JSON.stringify(o)}\n`)
const { db } = createDb(env.SPIKE_DB!)
const num = (k: string) => (env[k] ? Number(env[k]) : undefined)
const rt = await startRuntime({
  db, master: Buffer.from(env.SPIKE_MASTER!, 'hex'), dataDir: env.SPIKE_DATA!, gatewayUrl: env.SPIKE_GATEWAY!, internalSecret: 'spike-a',
  computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: env.SPIKE_HAND! },
  idleMs: num('SPIKE_IDLE_MS'), turnTimeoutMs: num('SPIKE_TURN_MS'), stuckMs: num('SPIKE_STUCK_MS'), firstEventMs: num('SPIKE_FIRST_MS'),
})
const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
rt.projector.postCard = async (b, r, card) => { const id = await post(b, r, card); out({ ev: 'card', messageId: id, card }); return id }
rt.projector.updateCard = async (m, card) => { await upd(m, card); out({ ev: 'card', messageId: m, card }) }
out({ ev: 'ready', pid: process.pid })

createInterface({ input: process.stdin }).on('line', async (line) => {
  const c = JSON.parse(line) as { cmd: string; [k: string]: any }
  try {
    if (c.cmd === 'prompt') {
      await db.insert(schema.run).values({ id: c.runId, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
      await rt.supervisor.prompt({ botId: privateSession('b1'), runId: c.runId, text: c.text, mode: 'followup' })
      out({ ev: 'prompted', runId: c.runId })
    } else if (c.cmd === 'answer') {
      await rt.gate.answer({ cardId: c.cardId, userId: 'u1', decision: c.decision })
      out({ ev: 'answered', cardId: c.cardId })
    } else if (c.cmd === 'runner') {
      out({ ev: 'runner', runner: rt.supervisor.runnerOf('s1') ?? null })
    } else if (c.cmd === 'close') {
      await rt.close(); out({ ev: 'closed' }); process.exit(0)
    }
  } catch (e) { out({ ev: 'error', cmd: c.cmd, message: (e as Error).message }) }
})
