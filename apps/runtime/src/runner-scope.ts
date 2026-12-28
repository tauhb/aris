import { eq } from 'drizzle-orm'
import { schema, type Db } from '@aris/db'
import { guestThreadOf, personThreadOf, realBot, threadOfSession, tryAsSession } from './session-key.ts'

type RunnerMessage = { type: string; botId?: unknown; runId?: unknown }

/**
 * Runner của một space chỉ được nói về bot, lượt và chat của space đó. Tin trỏ sang space khác bị bỏ.
 * Space của một bot, lượt, chat không đổi nên nhớ lại được: tin đã biết đi ngay, tin phải tra thì xếp hàng theo runner để giữ thứ tự.
 * Id không có trong DB thì cho qua (không phải của space nào khác).
 */
export function createScopeGuard(db: Db) {
  const spaces = new Map<string, string>()
  const queues = new Map<string, Promise<void>>()
  const tables = { bot: schema.bot, run: schema.run, thread: schema.thread } as const
  const refsOf = (m: RunnerMessage) => {
    const session = typeof m.botId === 'string' ? tryAsSession(m.botId) : undefined
    const thread = session && (threadOfSession(session) ?? personThreadOf(session) ?? guestThreadOf(session))
    return ([['bot', session && realBot(session)], ['thread', thread], ['run', m.runId]] as const)
      .flatMap(([table, id]) => (typeof id === 'string' && id ? [{ table, id, key: `${table}:${id}` }] : []))
  }
  const lookup = async (ref: ReturnType<typeof refsOf>[number]) => {
    const t = tables[ref.table]
    const [row] = await db.select({ spaceId: t.spaceId }).from(t).where(eq(t.id, ref.id))
    if (row) spaces.set(ref.key, row.spaceId)
  }

  /** Mọi tin của runner đi qua đây, kể cả lời gọi tool: tin đến sau không được chen lên trước tin đang chờ tra. `reject` chạy khi tin bị bỏ. */
  return (scope: string, m: RunnerMessage, next: () => void, reject?: () => void): void => {
    const refs = refsOf(m)
    const run = () => {
      const foreign = refs.find((r) => { const space = spaces.get(r.key); return space !== undefined && `space:${space}` !== scope })
      if (!foreign) return next()
      console.error(`[runtime] runner ${scope} gửi tin ${m.type} trỏ sang space khác (${foreign.table}), bỏ tin`)
      reject?.()
    }
    const missing = refs.filter((r) => !spaces.has(r.key))
    const waiting = queues.get(scope)
    if (!waiting && !missing.length) return run()
    const step: Promise<void> = (waiting ?? Promise.resolve()).then(() => Promise.all(missing.map(lookup))).then(run)
      .catch((e: Error) => console.error(`[runtime] không xử lý được tin ${m.type} của runner ${scope}:`, e.message))
      .finally(() => { if (queues.get(scope) === step) queues.delete(scope) })
    queues.set(scope, step)
  }
}
